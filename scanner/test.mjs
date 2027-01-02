// Teste com dados simulados (sem internet). Rode: node scanner/test.mjs
import './test-ambiente.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { runOnce, dumpReason, lpFalseAlarm } from './run.mjs';
import { buyScoreOk, entryCandidates as ecTest, profileCfg, readProfile } from './autobuy.mjs';
import { shallowEntry, baseBreakout } from './signals.mjs';
import { crazyEntry, simCrazy, marketTide, skepticOn, volumeFade } from './sim.mjs';
import { parseOps } from './api.mjs';
import { scamSignals, volumeRobo, tradesRobo } from './analyze.mjs';
import { entrySignal, exitSignal, trailStop, weakSignals, realizeCheck, breakoutSignal } from './signals.mjs';
process.env.FARO_HOJE ||= `${process.env.TMPDIR || '/tmp'}/faro-hoje-${process.pid}.json`; // o laço ao vivo de mentira não escreve em docs/

const cfg = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
const now = Date.UTC(2026, 10, 15, 21, 0, 0);
const min = 60000;

const pair = (mint, sym, o = {}) => ({
  chainId: 'solana', dexId: 'pumpswap', url: `https://dexscreener.com/solana/${mint}pair`, pairAddress: `${mint}pair`,
  baseToken: { address: mint, symbol: sym, name: `${sym} Coin` },
  priceUsd: String(o.price ?? 0.0012), priceNative: String((o.price ?? 0.0012) / 140), liquidity: { usd: o.liq ?? 60000 }, marketCap: o.mcap ?? 400000, fdv: o.mcap ?? 400000,
  pairCreatedAt: now - (o.ageMin ?? 180) * min,
  volume: { m5: 9000, h1: o.volH1 ?? 90000, h6: 210000, h24: 300000 },
  txns: { m5: { buys: 80, sells: 41 }, h1: { buys: o.buys ?? 700, sells: o.sells ?? 300 }, h6: { buys: 2900, sells: 2100 }, h24: { buys: 5200, sells: 4300 } },
  priceChange: { m5: 1.3, h1: o.ch1 ?? 22, h6: 64, h24: 140 },
  quoteToken: { symbol: 'SOL' }, boosts: { active: o.boosts ?? 100 },
  info: { imageUrl: null, websites: [{ label: 'Website', url: 'https://example.com' }], socials: [{ type: 'twitter', url: 'https://x.com/example' }] },
});

const holders = (pcts, extra = {}) => pcts.map((p, i) => ({ address: `acc${i}`, owner: `own${i}`, pct: p, insider: false, ...extra[i] }));

const report = (o = {}) => ({
  mintAuthority: o.mint ?? null, freezeAuthority: o.freeze ?? null,
  markets: [{ pubkey: 'POOL', liquidityAAccount: 'acc0', liquidityBAccount: 'vaultB', lp: { lpLockedPct: o.lp ?? 100 } }],
  topHolders: o.holders ?? holders([22, 3.1, 2.8, 2.5, 2.2, 2.0, 1.8, 1.6, 1.5, 1.4, 1.3]),
  knownAccounts: { own1: { name: 'Creator', type: 'CREATOR' } },
  creator: 'own1', creatorTokens: o.creatorTokens ?? [{}, {}],
  graphInsidersDetected: o.insiders ?? 0, totalHolders: o.totalHolders ?? 1800,
  score_normalised: o.score ?? 12, transferFee: { pct: o.fee ?? 0 }, tokenMeta: { mutable: false },
  rugged: false, risks: o.risks ?? [{ name: 'Low amount of LP Providers', level: 'warn' }],
});

// Cenários
const market = {
  GOOD1: [pair('GOOD1', 'GATO', {})],
  GOOD2: [pair('GOOD2', 'LUA', { volH1: 40000, buys: 520, sells: 480, ch1: 5, liq: 30000, mcap: 250000 })],
  MINTX: [pair('MINTX', 'GOLPE', {})],
  YOUNG: [pair('YOUNG', 'BEBE', { ageMin: 3 })],
  THIN: [pair('THIN', 'MAGRO', { liq: 4000, mcap: 90000 })],
  WHALE: [pair('WHALE', 'BALEIA', {})],
  SERIAL: [pair('SERIAL', 'REPETE', {})],
  FEE: [pair('FEE', 'TAXA', {})],
  NOLOCK: [pair('NOLOCK', 'SOLTA', {})],
  NOINFO: [pair('NOINFO', 'SEMINFO', {})],
};
const reports = {
  GOOD1: report(),
  GOOD2: report({ score: 30, totalHolders: 600 }),
  MINTX: report({ mint: 'SomeAuthority111' }),
  WHALE: report({ holders: holders([22, 18, 6, 5, 4, 3, 2, 2, 2, 1]), insiders: 12 }),
  SERIAL: report({ creatorTokens: new Array(14).fill({}) }),
  FEE: report({ fee: 5, risks: [{ name: 'Transfer fee', level: 'danger' }] }),
  NOLOCK: report({ lp: 0 }),
  NOINFO: { ...report(), markets: [] },
};

let rugCalls = 0;
let wallet = [];
const api = {
  criadorDe: async () => 'own1', // 19/12: lista negra de devs (o portão pede o creator de cada moeda)
  nasceuMortaHist: async () => ({ morta: false }), // 19/12: lançamento conferido nas velas (sem rede no teste)
  primeiraVermelha: async () => false,
  getWalletHoldings: async () => wallet,
  getSolBalance: async () => 1.84,
  getWalletOps: async (owner, lastSig) => lastSig ? { ops: [], lastSig } : {
    lastSig: 'sig4',
    ops: [
      // GATO: comprou 2x (0.5 SOL e 0.3 SOL) e vendeu um pouco
      { sig: 'sig1', at: now + 6 * min, mint: 'GOOD1', tokens: 62000, sol: -0.5 },
      { sig: 'sig2', at: now + 12 * min, mint: 'GOOD1', tokens: 33000, sol: -0.3 },
      { sig: 'sig3', at: now + 20 * min, mint: 'GOOD1', tokens: -5000, sol: 0.05 },
      // EXTRA: uma compra
      { sig: 'sig4', at: now + 25 * min, mint: 'EXTRA', tokens: 30, sol: -0.12 },
    ],
  },
  sleep: async () => {},
  SOL_POOL: 'SOLPOOL',
  getPriceAt: async (pool) => (pool === 'SOLPOOL' ? 150 : 0.002),
  getSolanaCandidates: async () => Object.keys(market).map((mint) => ({ mint, source: 'perfis novos', icon: null, description: '', links: [] })),
  getMarketData: async (mints) => new Map(mints.filter((m) => market[m]).map((m) => [m, market[m]])),
  getRugReport: async (mint) => { rugCalls++; return reports[mint]; },
  getCandles: async (pair) => {
    // 72 velas de 5 min simuladas (passeio aleatório determinístico)
    let p = 0.0009, seed = pair.length * 7919;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    return Array.from({ length: 72 }, (_, i) => {
      const o = p; const c = Math.max(1e-7, o * (1 + (rnd() - 0.46) * 0.08));
      const h = Math.max(o, c) * (1 + rnd() * 0.03), l = Math.min(o, c) * (1 - rnd() * 0.03);
      p = c; return [now - (72 - i) * 5 * min, o, h, l, c, Math.round(2000 + rnd() * 20000)];
    });
  },
};

// Rodada 1
let state = await runOnce({ api, cfg, state: {}, now });
const s = (m) => state.tokens[m];
assert.equal(s('GOOD1').status, 'aprovada', 'GOOD1 deveria ser aprovada');
assert.equal(s('GOOD2').status, 'aprovada', 'GOOD2 deveria ser aprovada');
assert.ok(s('GOOD1').score > s('GOOD2').score, 'GOOD1 tem mais força que GOOD2');
assert.equal(s('MINTX').status, 'reprovada');
assert.match(s('MINTX').reasons.join(), /emitir tokens/);
assert.equal(s('YOUNG').status, 'aguardando');
assert.match(s('YOUNG').reasons.join(), /Muito nova/);
assert.equal(s('THIN').status, 'aguardando');
assert.equal(s('WHALE'), undefined, 'dev segura 18%: dev grande não aparece em nada (19/12)');
assert.equal(s('SERIAL').status, 'aguardando');
assert.match(s('SERIAL').reasons.join(), /já criou 14/);
assert.equal(s('FEE').status, 'reprovada');
// Liquidez não travada, ou sem informação: nunca aprova
assert.notEqual(s('NOLOCK').status, 'aprovada');
assert.match(s('NOLOCK').reasons.join(), /travada/);
assert.notEqual(s('NOINFO').status, 'aprovada');
assert.match(s('NOINFO').reasons.join(), /Sem confirmação/);
// A pool (acc0 com 22%) não pode contar como holder
assert.ok(s('GOOD1').rug.top10Pct < 25, `top10 sem a pool: ${s('GOOD1').rug.top10Pct}`);
const callsR1 = rugCalls;

// Rodada 2: 5 min depois, GATO sobe 40%, LUA perde a liquidez
market.GOOD1 = [pair('GOOD1', 'GATO', { price: 0.0012 * 1.4 })];
market.GOOD2 = [pair('GOOD2', 'LUA', { price: 0.00025, liq: 4500, mcap: 40000 })]; // liquidez -85%: com 90%+ ela já sairia (rug) // 75%: 80% em 5 min já tiraria do Faro (despencou)
state = await runOnce({ api, cfg, state, now: now + 5 * min });
assert.equal(Math.round(s('GOOD1').changePct), 40);
assert.ok(s('GOOD2').safety.alerts.some((a) => a.id === 'liq-sumiu'));
assert.ok(rugCalls - callsR1 <= 2, `cache do RugCheck deveria evitar consultas repetidas (${rugCalls - callsR1})`);

// Rodada 3: você comprou GATO e tem uma moeda que o robô não aprovou (EXTRA).
// 35 min depois do alerta, o dev vende e a liquidez é destravada.
cfg.carteira.enderecoPublico = 'MinhaCarteiraPublica111';
wallet = [{ mint: 'GOOD1', amount: 90000, decimals: 6 }, { mint: 'EXTRA', amount: 30, decimals: 6 }];
market.EXTRA = [pair('EXTRA', 'EXTRA', { price: 0.5 })];
reports.EXTRA = report();
reports.GOOD1 = report({ lp: 20, holders: holders([22, 0.5, 2.8, 2.5, 2.2, 2.0, 1.8, 1.6, 1.5, 1.4, 1.3]) });
market.GOOD1 = [pair('GOOD1', 'GATO', { price: 0.0012 * 1.1, liq: 25000, buys: 100, sells: 400 })];
state = await runOnce({ api, cfg, state, now: now + 35 * min });
const g = s('GOOD1');
assert.equal(g.held, true);
assert.equal(g.safety.level, 'danger', JSON.stringify(g.safety));
const ids = g.safety.alerts.map((a) => a.id);
for (const id of ['lp', 'dev-vendendo', 'liq-caiu', 'vendas']) assert.ok(ids.includes(id), `faltou alerta ${id}: ${ids}`);
assert.equal(s('EXTRA').status, 'carteira');
assert.equal(s('EXTRA').safety.level, 'ok', JSON.stringify(s('EXTRA').safety));
assert.ok(s('EXTRA').checks.length > 0, 'moeda da carteira deveria ter análise');
const firstAt = g.safety.alerts[0].at;
// Sua operação
assert.equal(state.wallet.solBalance, 1.84);
assert.ok(g.position.known, 'posição do GATO deveria ser conhecida');
assert.ok(Math.abs(g.position.spentSol - 0.8) < 1e-9);
assert.equal(g.position.buys, 2);
assert.equal(g.position.sells, 1);
assert.ok(Math.abs(g.position.avgPriceSol - 0.8 / 95000) < 1e-12);
assert.ok(g.position.minPriceUsd < g.position.maxPriceUsd);
assert.ok(Number.isFinite(g.position.pnlPct));
assert.ok(s('EXTRA').position.known);
// realizado: vendeu 5000 por 0.05 SOL, custo médio 0.8/95000 por token
assert.ok(Math.abs(g.position.realizedSol - (0.05 - 5000 * 0.8 / 95000)) < 1e-12);
assert.equal(g.history.length, 3);
assert.ok(g.history[0].tokens < 0, 'histórico começa pela mais recente (a venda)');

// Rodada 4: alerta continua com o mesmo horário (não "pisca" como novo)
state = await runOnce({ api, cfg, state, now: now + 40 * min });
assert.equal(s('GOOD1').safety.alerts.find((a) => a.id === g.safety.alerts[0].id).at, firstAt);
cfg.carteira.enderecoPublico = '';

// Dados visuais para os cards
assert.equal(s('GOOD1').periods.m5.buys, 80);
assert.equal(s('GOOD1').boosts, 100);
assert.equal(s('GOOD1').quoteSymbol, 'SOL');
assert.ok(s('GOOD1').priceNative > 0);
assert.equal(s('GOOD1').candles.length, 72);
assert.ok(s('GOOD1').hist.length >= 3);
assert.equal(s('MINTX').candles, undefined, 'reprovada não precisa de velas');

// Leitura de uma transação real simplificada: comprou 1000 TOKEN pagando 0.25 SOL
const fakeTx = {
  blockTime: 1763240000,
  transaction: { message: { accountKeys: [{ pubkey: 'ME' }, { pubkey: 'POOL' }] } },
  meta: { err: null, preBalances: [2_000_000_000, 0], postBalances: [1_750_000_000, 0],
    preTokenBalances: [], postTokenBalances: [{ owner: 'ME', mint: 'TOKEN', uiTokenAmount: { uiAmount: 1000 } }] },
};
const ops = parseOps(fakeTx, 'ME', 'abc');
assert.equal(ops.length, 1);
assert.equal(ops[0].tokens, 1000);
// a taxa de criação da conta (~0,002 SOL) não conta como custo
assert.ok(Math.abs(ops[0].sol - (-0.25 + 0.00203928)) < 1e-9);

// Compra paga em USDC: o valor em dólar fica guardado para virar SOL equivalente
const usdcTx = { blockTime: 1700000000, transaction: { message: { accountKeys: ['ME'] } }, meta: { preBalances: [1e9], postBalances: [1e9 - 5000],
  preTokenBalances: [{ owner: 'ME', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', uiTokenAmount: { uiAmount: 100 } }, { owner: 'ME', mint: 'TOK', uiTokenAmount: { uiAmount: 5 } }],
  postTokenBalances: [{ owner: 'ME', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', uiTokenAmount: { uiAmount: 70 } }, { owner: 'ME', mint: 'TOK', uiTokenAmount: { uiAmount: 505 } }] } };
const uops = parseOps(usdcTx, 'ME', 'u1');
assert.equal(uops.length, 1);
assert.equal(uops[0].tokens, 500);
assert.equal(uops[0].stable, -30);
// Preço do SOL do minuto exato gravado em cada transação da carteira
assert.ok(state.wallet.ops.every((o) => o.px === 1 && o.solUsd === 150));

// Custo igual ao da Phantom: só o SOL que entrou na troca (taxas de rede e de contas ficam de fora)
const jupTx = { blockTime: 1700000000, transaction: { message: { accountKeys: ['ME', 'TMP', 'ATA'], instructions: [] } }, meta: { fee: 145000,
  preBalances: [20000000, 0, 0], postBalances: [5047527, 0, 1513840],
  preTokenBalances: [], postTokenBalances: [{ accountIndex: 2, owner: 'ME', mint: 'TOK', uiTokenAmount: { uiAmount: 5214.8 } }],
  innerInstructions: [{ instructions: [
    { program: 'spl-token', parsed: { type: 'initializeAccount3', info: { account: 'TMP', mint: 'So11111111111111111111111111111111111111112', owner: 'ME' } } },
    { program: 'spl-token', parsed: { type: 'transferChecked', info: { source: 'TMP', destination: 'POOL', mint: 'So11111111111111111111111111111111111111112', tokenAmount: { amount: '11837005' } } } },
    { program: 'spl-token', parsed: { type: 'transferChecked', info: { source: 'TMP', destination: 'FEE1', mint: 'So11111111111111111111111111111111111111112', tokenAmount: { amount: '2926' } } } },
    { program: 'spl-token', parsed: { type: 'transfer', info: { source: 'TMP', destination: 'FEE2', amount: '101502' } } },
    { program: 'spl-token', parsed: { type: 'transferChecked', info: { source: 'POOLTOK', destination: 'ATA', mint: 'TOK', tokenAmount: { amount: '5214804845' } } } },
  ] }] } };
const jops = parseOps(jupTx, 'ME', 'j1');
assert.equal(jops.length, 1);
assert.ok(Math.abs(jops[0].sol - -0.011941433) < 1e-12);

// Venda automática: só o que MUDOU para golpe depois da compra
const cfgT = { filtros: { lpTravadaMinPct: 90 } };
const base0 = { lpLockedPct: 100, devPct: 4, mint: false, freeze: false };
assert.equal(scamSignals(base0, { lpLockedPct: 100, devPct: 4, mintAuthority: null, freezeAuthority: null }, cfgT).length, 0);
assert.equal(scamSignals(base0, { lpLockedPct: 20, devPct: 4, mintAuthority: null, freezeAuthority: null }, cfgT).length, 1);
assert.equal(scamSignals(base0, { lpLockedPct: 100, devPct: 1, mintAuthority: 'X', freezeAuthority: null }, cfgT).length, 1, 'dev com 4% vendendo não é golpe (26/11)');
assert.equal(scamSignals({ ...base0, devPct: 8 }, { lpLockedPct: 100, devPct: 1, mintAuthority: 'X', freezeAuthority: null }, cfgT).length, 2, 'dev com 8% vendendo é golpe');
assert.equal(scamSignals(base0, { rugged: true, lpLockedPct: 100, devPct: 4 }, cfgT).length, 1);
// moeda comprada já sem liquidez travada não dispara venda
{ const { rugAlerts } = await import('./analyze.mjs');
  const sumZ = { devPct: 0, top10Pct: 20, insiders: 0, lpLockedPct: 100, dangerRisks: [], mintAuthority: null, freezeAuthority: null };
  const a = rugAlerts({ devPct: 12, top10Pct: 20, insiders: 0, dangerNames: [] }, sumZ, cfgT).find((x) => x.id === 'dev-vendendo');
  assert.equal(a.level, 'info', 'dev que zerou não é perigo (27/11)');
  const b = rugAlerts({ devPct: 12, top10Pct: 20, insiders: 0, dangerNames: [] }, { ...sumZ, devPct: 5 }, cfgT).find((x) => x.id === 'dev-vendendo');
  assert.equal(b.level, 'danger', 'dev grande vendendo em parte continua perigo'); }
assert.equal(scamSignals({ ...base0, devPct: 5.1 }, { lpLockedPct: 100, devPct: 0, mintAuthority: null, freezeAuthority: null }, cfgT).length, 0, 'dev que zerou não vende a posição (27/11, Zhaki)');
assert.equal(scamSignals({ lpLockedPct: 0, devPct: 0 }, { lpLockedPct: 0, devPct: 0 }, cfgT).length, 0);

// Simulação e compra automática: entram no sinal de boa entrada; saem no +100% ou no stop
{
  const { simStep } = await import('./sim.mjs');
  const { entryCandidates, readSwitch, buyLimits } = await import('./autobuy.mjs');
  const cfgS = { compra: { solPorCompra: 0.05, scoreMinimo: 70, maxComprasPorDia: 5 }, simulacao: { ligado: true }, venda: { lucro: { alvoPct: 100 } } };
  const sig = (at) => ({ tipo: 'entrada', fase: 'entrada', boa: true, stop: 0.8, alvo: 1.6, rr: 3, at, msg: 'ok' });
  const tk = {
    A: { mint: 'A', symbol: 'AAA', status: 'aprovada', priceUsd: 1, score: 80, candles: [], sinal: sig(1000) },
    B: { mint: 'B', symbol: 'BBB', status: 'aprovada', priceUsd: 1, score: 50, candles: [], sinal: sig(1000) },
    D: { mint: 'D', symbol: 'DDD', status: 'aprovada', priceUsd: 1, score: 90, candles: [], sinal: { ...sig(1000), boa: false, fase: 'zona' } },
    E: { mint: 'E', symbol: 'EEE', status: 'aprovada', priceUsd: 1, score: 90, candles: [], held: true, sinal: sig(1000) },
  };
  assert.deepEqual(entryCandidates(tk, cfgS, 1000).map((t) => t.mint), ['A'], 'só A: B nota baixa, D sem boa entrada, E já é sua');
  assert.equal(entryCandidates(tk, cfgS, 1000 + 11 * 60000).length, 0, 'sinal velho não compra');
  const st = {}; const logs = [];
  simStep({ state: st, tokens: tk, candidates: entryCandidates(tk, cfgS, 1000), cfg: cfgS, now: 1000, log: (m) => logs.push(m) });
  assert.equal(st.sim.open.length, 1);
  tk.A.priceUsd = 2.1; // passou do +100%
  simStep({ state: st, tokens: tk, candidates: [], cfg: cfgS, now: 2000, log: (m) => logs.push(m) });
  assert.equal(st.sim.closed[0].why, 'alvo');
  assert.ok(st.sim.closed[0].pnlPct > 85 && st.sim.closed[0].pnlPct < 100); // descontados os custos
  tk.C = { mint: 'C', symbol: 'CCC', status: 'aprovada', priceUsd: 1, score: 90, candles: [], sinal: sig(3000) };
  simStep({ state: st, tokens: tk, candidates: entryCandidates(tk, cfgS, 3000), cfg: cfgS, now: 3000, log: (m) => logs.push(m) });
  tk.C.priceUsd = 0.7;
  simStep({ state: st, tokens: tk, candidates: [], cfg: cfgS, now: 4000, log: (m) => logs.push(m) });
  assert.equal(st.sim.closed[0].why, 'stop');
  assert.ok(st.sim.closed[0].pnlPct < -25);
  assert.equal(st.sim.stats.ops, 2);

  // Interruptor: só vale memo assinado pela própria carteira; o mais recente manda
  const memos = [{ sig: 'x1', memo: '[18] faro:compra=on', at: 3 }, { sig: 'x2', memo: '[19] faro:compra=off', at: 2 }];
  assert.equal((await readSwitch(memos, async () => true)).on, true);
  assert.equal((await readSwitch(memos, async (s) => s !== 'x1')).on, false, 'memo de terceiro é ignorado');
  assert.equal(await readSwitch([{ sig: 'y', memo: 'oi', at: 1 }], async () => true), null);
  // Interruptor da venda (20/11): só memo da própria carteira, o mais recente manda, e não confunde com o da compra
  { const { readSellSwitch } = await import('./autobuy.mjs');
    const mv = [{ sig: 'v1', memo: 'faro:compra=on', at: 4 }, { sig: 'v2', memo: 'faro:venda=off', at: 3 }, { sig: 'v3', memo: 'faro:venda=on', at: 2 }];
    assert.equal((await readSellSwitch(mv, async () => true)).on, false);
    assert.equal((await readSellSwitch(mv, async (s) => s !== 'v2')).on, true, 'memo de terceiro é ignorado');
    assert.equal(await readSellSwitch([{ sig: 'z', memo: 'faro:compra=off', at: 1 }], async () => true), null); }

  // Travas: 2 abertas no máximo, perda do dia para tudo
  const now = Date.parse('2026-11-16T18:00:00Z');
  const stL = { trades: [{ ok: true, auto: true, mint: 'P', at: now - 3600e3 }, { ok: true, auto: true, mint: 'Q', at: now - 1800e3 }], wallet: { ops: [
    { mint: 'Q', at: now - 1800e3, sol: -0.05 }, { mint: 'Q', at: now - 600e3, sol: 0.02 }] } };
  const L1 = buyLimits(stL, { P: { held: true }, Q: {} }, cfgS, now);
  assert.equal(L1.open, 1); assert.equal(L1.room, 1); assert.equal(L1.stopped, false);
  stL.wallet.ops.push({ mint: 'Q', at: now - 500e3, sol: -0.2 });
  assert.equal(buyLimits(stL, { P: { held: true }, Q: {} }, cfgS, now).stopped, true);
}

// Compra real só com as travas: sem a variável AUTO_BUY e sem o interruptor, não compra
assert.equal(state.lastRun.autoBuy, false);
assert.equal(state.lastRun.autoCompra, null);

// Sinais de entrada e saída (alta, correção até 61,8%, reação com compra)
{
  const T0 = Date.now() - 80 * 300000; const c = [];
  const push = (o, h, l, cl, v = 100) => c.push([T0 + c.length * 300000, o, h, l, cl, v]);
  for (let i = 0; i < 20; i++) push(1, 1.02, 0.98, 1);
  for (let i = 0; i < 10; i++) { const a = 1 + i * 0.1; push(a, a + 0.12, a - 0.02, a + 0.1, 300); }
  assert.equal(entrySignal(c).fase, 'esticada', 'no topo: esperar');
  for (let i = 0; i < 8; i++) { const a = 2.1 - i * 0.09; push(a, a + 0.02, a - 0.09, a - 0.08, 80); }
  assert.equal(entrySignal(c, { buys5: 5, sells5: 9 }).fase, 'zona', 'caindo na zona: ainda não');
  push(1.38, 1.40, 1.37, 1.39, 60); push(1.39, 1.47, 1.385, 1.46, 150);
  const e = entrySignal(c, { buys5: 12, sells5: 6, safety: 'ok', shape: 'organica' });
  assert.equal(e.fase, 'entrada'); assert.ok(e.rr >= 2 && e.stop < 1.37 && e.alvo === 2.12);
  // 16/11: nota baixa não vira "Boa entrada" (mas fica marcada para o teste da nota da aprovação)
  const ok = { buys5: 12, sells5: 6, safety: 'ok', shape: 'organica' };
  const lowS = entrySignal(c, { ...ok, score: 38, notaMin: 60 });
  assert.ok(!lowS.boa && lowS.notaBaixa && /nota da moeda está em 38/.test(lowS.msg), 'nota 38: sem sinal');
  assert.equal(entrySignal(c, { ...ok, score: 65, notaMin: 60 }).boa, true, 'nota 65: sinal normal');
  // 16/11: não repete o sinal se o último "Boa entrada" da moeda não subiu 10%
  const nowS = Date.now();
  const rep = entrySignal(c, { ...ok, now: nowS, boaPrev: { at: nowS - 40 * 60000, px: 1.4, max: 1.48 } });
  assert.ok(!rep.boa && rep.fase === 'repetido' && /há 40 min/.test(rep.msg), 'GOAT: sinal repetido');
  assert.equal(entrySignal(c, { ...ok, now: nowS, boaPrev: { at: nowS - 40 * 60000, px: 1.4, max: 1.6 } }).boa, true, 'o anterior andou: pode repetir');
  assert.equal(entrySignal(c, { ...ok, now: nowS, boaPrev: { at: nowS - 5 * 60000, px: 1.4, max: 1.4 } }).boa, true, 'o mesmo sinal, ainda fresco');
  assert.equal(entrySignal(c, { ...ok, now: nowS, boaPrev: { at: nowS - 25 * 3600000, px: 1.4, max: 1.4 } }).boa, true, 'passou 24h: vale de novo');
  const at = c[c.length - 1][0];
  assert.equal(exitSignal(c, { entryPx: 1.45, entryAt: at }, { px: 2.1 }).fase, 'realizar');
  assert.equal(exitSignal(c, { entryPx: 1.45, entryAt: at }, { px: 1.0 }).fase, 'sair');
  assert.equal(exitSignal(c, { entryPx: 1.45, entryAt: at }, { px: 1.6 }).fase, 'segurar');
}

// Stop móvel: desligado antes de +30%, depois trava lucro e nunca desce
{
  const T0 = Date.now() - 40 * 300000; const c = [];
  const push = (o, h, l, cl) => c.push([T0 + c.length * 300000, o, h, l, cl, 100]);
  push(1, 1.02, 0.98, 1); push(1, 1.1, 0.99, 1.08);
  assert.equal(trailStop(c, { entryPx: 1, entryAt: T0 }).ativo, false);
  const seq = [1.15, 1.1, 1.25, 1.2, 1.18, 1.35, 1.3, 1.45, 1.4, 1.38, 1.5];
  for (const v of seq) push(v - 0.03, v + 0.03, v - 0.05, v);
  const tr = trailStop(c, { entryPx: 1, entryAt: T0 }, { ativarPct: 30, distanciaPct: 25, minimoTravadoPct: 5 });
  assert.ok(tr.ativo && tr.stop >= 1.05 && tr.stop <= 1.53 * 0.88 + 1e-9, 'stop entre +5% e 12% abaixo do topo');
  const lower = trailStop(c.slice(0, 6), { entryPx: 1, entryAt: T0 }, {}, tr.stop);
  assert.ok(lower.stop >= tr.stop, 'nunca desce');
  assert.equal(exitSignal(c, { entryPx: 1, entryAt: T0 }, { px: tr.stop * 0.98, trail: tr }).fase, 'sair');
}

// Realização: +50% com 2 sinais de fraqueza, +80% com 1 sinal forte, senão segura
{
  const forte = [{ id: 'vendas', forte: true }], fraco = [{ id: 'recuo', forte: false }];
  assert.equal(realizeCheck(40, [...forte, ...fraco]).sell, false);
  assert.equal(realizeCheck(60, forte).sell, false);
  assert.equal(realizeCheck(60, [...forte, ...fraco]).sell, true);
  assert.equal(realizeCheck(85, fraco).sell, false);
  assert.equal(realizeCheck(85, forte).sell, true);
  const w = weakSignals({ buys5: 4, sells5: 8, vol5: 10, volH1: 1200, fromPeak: 16 });
  assert.deepEqual(w.map((x) => x.id), ['vendas', 'volume', 'recuo']);
}

// VI (16/11): subiu +44%, corrigiu 27% sem voltar à entrada. O stop fica logo acima da entrada até +60%
{
  const T0 = Date.now() - 20 * 300000; const c = [];
  const push = (o, h, l, cl) => c.push([T0 + c.length * 300000, o, h, l, cl, 100]);
  push(0.0000392, 0.0000439, 0.0000365, 0.000039); push(0.000039, 0.0000406, 0.0000319, 0.0000383);
  push(0.0000383, 0.0000522, 0.0000378, 0.0000443); push(0.0000443, 0.0000578, 0.0000414, 0.0000517); push(0.0000517, 0.0000529, 0.0000422, 0.000045);
  const tr = trailStop(c, { entryPx: 0.00004, entryAt: T0 }, { ativarPct: 30, seguirAPartirPct: 60, distanciaPct: 25, minimoTravadoPct: 5 });
  assert.ok(tr.ativo && Math.abs(tr.stop - 0.000042) < 1e-12, 'stop na entrada +5%');
  assert.ok(0.0000422 > tr.stop, 'a mínima da correção não teria vendido');
}

// Bundle (GTAHUB 16/11): 16 carteiras com 1,0% a 1,5% cada, vendidas juntas. Top 10 só 23%, sem insiders.
{
  const { summarizeRug } = await import('./analyze.mjs');
  const bundle = [1.02, 1.49, 1.37, 1.53, 1.41, 1.2, 1.3, 1.45, 1.1, 1.25, 1.33, 1.18, 1.4, 1.22, 1.5, 1.28];
  const rep = (pcts) => ({ topHolders: pcts.map((p, i) => ({ address: 'A' + i, owner: 'O' + i, pct: p })), markets: [] });
  const b = summarizeRug(rep([4, 2.5, ...bundle, 0.3, 0.2]));
  assert.ok(b.twinCount >= 7 && b.twinPct >= 10, `bundle detectado (${b.twinCount} carteiras, ${b.twinPct.toFixed(1)}%)`);
  const normal = summarizeRug(rep([6, 4.1, 3.2, 2.4, 1.9, 1.5, 1.1, 0.9, 0.8, 0.7, 0.6, 0.55]));
  assert.ok(normal.twinCount < 7, `distribuição normal não é bundle (${normal.twinCount})`);
  // ROCCO (16/11): 17 carteiras pequenas, ~0,66% cada (11,2% juntas) = cauda normal de holders, não bundle
  const rocco = summarizeRug(rep([5, 3, 2.2, ...Array.from({ length: 17 }, (_, i) => 0.58 + (i % 5) * 0.035)]));
  assert.ok(rocco.twinCount < 7, `cauda de holders pequenos não é bundle (${rocco.twinCount})`);
}

// Dev com histórico de moedas mortas (SENT, 6STAR) e dev de golpe anterior: reprovados no item Dev
{
  const { summarizeRug, runChecks } = await import('./analyze.mjs');
  const cfgD = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  const m = { liquidityUsd: 20000, mcapUsd: 90000, ageMin: 20, priceChangeH1: 10, volumeH1: 5000, buysH1: 100, sellsH1: 80, buyRatioH1: 55 };
  const base = { topHolders: [{ address: 'a', owner: 'o', pct: 3 }], markets: [{ lp: { lpLockedPct: 100 } }], creator: 'DEV1', score_normalised: 1, totalHolders: 900 };
  const dev = (rep, extra = {}) => runChecks(m, summarizeRug({ ...base, ...rep }), { ...cfgD, ...extra }).find((c) => c.id === 'dev');
  assert.equal(dev({ creatorTokens: [{ marketCap: 2033 }, { marketCap: 8101 }] }).ok, false);
  assert.equal(dev({ creatorTokens: [{ marketCap: 2033 }, { marketCap: 450000 }] }).ok, true, 'dev com uma moeda que deu certo passa');
  assert.equal(dev({}, { __badDevs: { DEV1: { symbol: 'PASSED' } } }).ok, false);
  assert.match(dev({}, { __badDevs: { DEV1: { symbol: 'PASSED' } } }).detail, /golpe anterior \(PASSED\)/);
}

// Reentrada: saiu no stop e a moeda segue viva -> volta a ser candidata; sem liquidez (golpe) não
{
  const { entryCandidates } = await import('./autobuy.mjs');
  const cfgR = { compra: { scoreMinimo: 70 }, simulacao: {} };
  const sig = { tipo: 'entrada', fase: 'entrada', boa: true, stop: 0.8, alvo: 1.6, rr: 3, at: 1000 };
  const tk = {
    R: { mint: 'R', symbol: 'REE', status: 'carteira', priceUsd: 1, score: 80, sinal: sig, reentry: { at: 500 }, liquidityUsd: 20000, entryLiquidityUsd: 22000 },
    G: { mint: 'G', symbol: 'GOL', status: 'carteira', priceUsd: 1, score: 80, sinal: sig, reentry: { at: 500 }, liquidityUsd: 2000, entryLiquidityUsd: 22000 },
  };
  assert.deepEqual(entryCandidates(tk, cfgR, 1000).map((t) => t.mint), ['R']);
}

// Modo curva é só simulação: a compra de verdade nunca entra numa moeda ainda na curva da pump.fun
{
  const { entryCandidates } = await import('./autobuy.mjs');
  const sig = { tipo: 'entrada', fase: 'entrada', boa: true, stop: 0.8, alvo: 1.6, rr: 3, at: 1000 };
  const tk = { C: { mint: 'C', status: 'aguardando', score: 90, dexId: 'pumpfun', sinal: sig, priceUsd: 1 }, P: { mint: 'P', status: 'aprovada', score: 90, dexId: 'pumpswap', sinal: sig, priceUsd: 1 } };
  assert.deepEqual(entryCandidates(tk, { compra: {}, simulacao: {} }, 1000).map((t) => t.mint), ['P']);
}

// Rompimento: pausa perto do topo e rompe a máxima com volume (sim); sem volume ou já esticada, não
{
  const T0 = Date.now() - 20 * 300000; const c = [];
  const push = (o, h, l, cl, v) => c.push([T0 + c.length * 300000, o, h, l, cl, v]);
  [[9, 10.2, 8.8, 10, 800], [10, 12, 9.5, 11.5, 900], [11.5, 14, 11, 13.6, 1500], [13.6, 16, 13, 15.5, 1800], [15.5, 16.2, 14.2, 14.8, 700], [14.8, 15.9, 14.3, 15.4, 600], [15.4, 16, 14.6, 15.2, 650]].forEach((x) => push(...x));
  push(15.2, 17.4, 15.1, 17.2, 1400);
  const b = breakoutSignal(c, { buys5: 70, sells5: 30 });
  assert.ok(b && b.fase === 'rompimento' && b.stop < 14.3 && b.rr === 2.5, 'rompimento com volume');
  c[c.length - 1][5] = 500; assert.equal(breakoutSignal(c, {}), null, 'sem volume não');
  c[c.length - 1][5] = 1400; assert.equal(breakoutSignal(c, { px: 19.5 }), null, 'já esticada não');
}

// O painel tem uma cópia da lógica dos sinais: as duas precisam ser iguais
{
  const norm = (x) => x.replace(/export /g, '').replace(/\s+/g, ' ').trim();
  const html = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  const a = html.indexOf('</sinais>'), b = html.indexOf('// </fim-sinais>');
  const src = await readFile(new URL('./signals.mjs', import.meta.url), 'utf8');
  assert.equal(norm(html.slice(a + 9, b)), norm(src), 'copie scanner/signals.mjs para o painel (entre <sinais> e </fim-sinais>)');
}

console.log('\nTodos os testes passaram.');
console.log(JSON.stringify(state.lastRun.counts));

// Gera um exemplo para visualizar o painel sem internet

// Despejo (goldie 16/11): -70% em 2 min, ou estrutura quebrada + insiders novos -> sai do radar
{
  const now = Date.UTC(2026, 10, 16, 23, 45);
  const hist = [[now - 15 * 60000, 55e-6], [now - 10 * 60000, 57e-6], [now - 5 * 60000, 40e-6]];
  assert.match(dumpReason({ hist }, 17e-6, now), /Despejo: caiu 70%/);
  assert.equal(dumpReason({ hist }, 45e-6, now), null);
  const ins = { hist: [[now - 5 * 60000, 25e-6]], approvedAt: now - 3600e3, sinal: { fase: 'quebrou' }, safety: { alerts: [{ id: 'insiders', at: now - 60000, msg: 'Apareceram 4 carteiras ligadas entre si (insiders)' }] } };
  assert.match(dumpReason(ins, 20e-6, now), /Perdeu a estrutura.*insiders/);
  assert.equal(dumpReason({ ...ins, sinal: { fase: 'zona' } }, 20e-6, now), null);
  // GOAT/GIFT: "liquidez destravada" com a liquidez de pé = alarme falso, não fica perigo
  const a = { kind: 'golpe', why: 'golpe no contrato: liquidez destravada (era 100%, agora 0%)' };
  assert.equal(lpFalseAlarm({ entryLiquidityUsd: 16058, liquidityUsd: 15015 }, a), true);
  assert.equal(lpFalseAlarm({ entryLiquidityUsd: 16058, liquidityUsd: 3000 }, a), false);
  assert.equal(lpFalseAlarm({ entryLiquidityUsd: 16058, liquidityUsd: 15015 }, { kind: 'golpe', why: 'mint authority ativa' }), false);
}

// Nota da aprovação (só simulação): a correção que gera o sinal derruba a nota de agora (GOAT 16/11: 54)
{
  const cfgT = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  const parts = (h, l, s2, d) => [{ label: 'Holders', pts: h }, { label: 'Tamanho da liquidez', pts: l }, { label: 'Segurança (RugCheck)', pts: s2 }, { label: 'Distribuição', pts: d }, { label: 'Força de compra', pts: 0 }];
  const base = { score: 54, approvalScore: 78, scoreParts: parts(10, 6, 12, 8), safety: { level: 'ok', alerts: [] } };
  assert.equal(buyScoreOk(base, cfgT, false), false);
  assert.equal(buyScoreOk(base, cfgT, true), true);
  assert.equal(buyScoreOk({ ...base, approvalScore: 65 }, cfgT, true), false);
  assert.equal(buyScoreOk({ ...base, scoreParts: parts(5, 5, 5, 5) }, cfgT, true), false);
  assert.equal(buyScoreOk({ ...base, safety: { level: 'warn', alerts: [{ id: 'insiders' }] } }, cfgT, true), false);
  assert.equal(buyScoreOk({ ...base, score: 75 }, cfgT, true), false); // já entra pela regra normal
  const now = Date.now();
  const tok = { mint: 'X', symbol: 'X', status: 'aprovada', approvedAt: now - 3600e3, dexId: 'pumpswap', liquidityUsd: 15000, entryLiquidityUsd: 16000, sinal: { tipo: 'entrada', boa: true, at: now, rr: 3 }, ...base };
  assert.equal(ecTest({ X: tok }, cfgT, now).length, 0);
  assert.equal(ecTest({ X: tok }, cfgT, now, { byApproval: true }).length, 1);
  // sinal com nota abaixo de 60 (notaBaixa) ainda serve só para o teste da nota da aprovação
  const tokNb = { ...tok, sinal: { tipo: 'entrada', boa: false, notaBaixa: true, at: now, rr: 3 } };
  assert.equal(ecTest({ X: tokNb }, cfgT, now, { byApproval: true }).length, 1);
  // 16/11: compra automática só depois de 15 min no Radar (PASSED, VI e SENT viraram rug comprados com 2 a 9 min)
  const fresh = { ...tok, score: 80, approvedAt: now - 9 * 60000 };
  assert.equal(ecTest({ X: fresh }, cfgT, now).length, 0, 'aprovada há 9 min: espera');
  assert.equal(ecTest({ X: { ...fresh, approvedAt: now - 16 * 60000 } }, cfgT, now).length, 1, 'aprovada há 16 min: pode');
}

// Perfis: Agressivo por cima da configuração, sem mexer na base
{
  const cfgT = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  const A = profileCfg(cfgT, 'agressivo');
  assert.equal(A.compra.scoreMinimo, 60); assert.equal(A.simulacao.riscoRetornoMin, 1.5); assert.equal(A.compra.maxComprasPorDia, cfgT.perfis.agressivo.compra.maxComprasPorDia);
  assert.equal(cfgT.compra.scoreMinimo, 70); assert.equal(cfgT.simulacao.riscoRetornoMin, 2); // a base não muda
  assert.equal(A.filtros.bundlePctMin, cfgT.filtros.bundlePctMin); // travas de golpe iguais
  const memos = [{ sig: 'b', memo: 'faro:perfil=agressivo' }, { sig: 'a', memo: 'faro:perfil=conservador' }];
  assert.equal((await readProfile(memos, async () => true)).name, 'agressivo');
  assert.equal((await readProfile(memos, async (sg) => sg === 'a')).name, 'conservador'); // memo não assinado pela carteira não vale
  // Rompimento de base (GTA 16/11): 4h presa entre ~650 e ~830, depois fecha acima com volume
  const t0 = Date.UTC(2026, 10, 16, 20);
  const base = Array.from({ length: 48 }, (_, i) => { const m = 740 + 80 * Math.sin(i / 3); return [t0 + i * 3e5, m, m + 10, m - 10, m + 5, 100]; });
  const brk = [...base, [t0 + 48 * 3e5, 830, 905, 828, 900, 400]];
  const bb = baseBreakout(brk, { buys5: 80, sells5: 30, safety: 'ok' });
  assert.ok(bb && bb.base && bb.rr >= 1.5, 'rompimento de base detectado');
  assert.equal(baseBreakout([...base, [t0 + 48 * 3e5, 830, 905, 828, 900, 90]], { safety: 'ok' }), null); // sem volume não vale
  // Entrada rasa na 38,2% (LEOSTAR 16/11): alta forte, corrige ~40% e reage com compra
  const up = Array.from({ length: 20 }, (_, i) => { const p = 400 + i * 45; return [t0 + i * 3e5, p, p + 20, p - 5, p + 15, 100]; });
  const top = up[19][2]; const lo0 = up[0][3]; const r40 = top - (top - lo0) * 0.4;
  const dn = [[t0 + 20 * 3e5, top - 20, top - 10, r40 + 30, r40 + 40, 80], [t0 + 21 * 3e5, r40 + 40, r40 + 45, r40, r40 + 5, 80], [t0 + 22 * 3e5, r40 + 5, r40 + 10, r40 + 1, r40 + 2, 80], [t0 + 23 * 3e5, r40 + 2, r40 + 60, r40 + 1, r40 + 55, 150]];
  const se = shallowEntry([...up, ...dn], { shape: 'organica', buyRatioH1: 62, buys5: 40, sells5: 20, safety: 'ok' });
  assert.ok(se && se.raso && se.rr >= 1.5, 'entrada rasa detectada');
  assert.equal(shallowEntry([...up, ...dn], { shape: 'organica', buyRatioH1: 45, safety: 'ok' }), null); // sem compra dominando não vale
  // Candidatos do agressivo usam o sinal agressivo e a nota 60
  const now = Date.now();
  const tok = { mint: 'Y', symbol: 'Y', status: 'aprovada', approvedAt: Date.now() - 3600e3, dexId: 'pumpswap', score: 63, safety: { level: 'ok', alerts: [] }, sinal: { tipo: 'entrada', boa: false, at: now }, sinalAgr: { ...se, at: now } };
  assert.equal(ecTest({ Y: tok }, cfgT, now).length, 0);
  const ag = ecTest({ Y: tok }, A, now, { agr: true });
  assert.equal(ag.length, 1); assert.equal(ag[0]._agrTipo, '38,2%'); assert.equal(ag[0].sinal.raso, true);
  assert.equal(ecTest({ Y: { ...tok, dexId: 'pumpfun' } }, A, now, { agr: true }).length, 0); // nunca na curva
  assert.equal(ecTest({ Y: { ...tok, safety: { level: 'danger', alerts: [] } } }, A, now, { agr: true }).length, 0);
}

// Perfil Crazy (só simulação): primeira correção depois do Radar, US$ 3, +50%
{
  const cfgT = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  const L = cfgT.perfis.enlouquecido;
  const t0 = Date.UTC(2026, 10, 16, 22), ap = t0;
  const cs = [[t0, 100, 110, 99, 108, 1], [t0 + 3e5, 108, 140, 107, 138, 1], [t0 + 6e5, 138, 139, 112, 115, 1], [t0 + 9e5, 115, 122, 114, 121, 1]];
  const tok = { mint: 'Z', symbol: 'Z', status: 'aprovada', approvedAt: ap, dexId: 'pumpswap', score: 62, safety: { level: 'ok' }, shape: { tipo: 'organica' }, candles: cs, priceUsd: 121, periods: { m5: { buys: 30, sells: 20 } } };
  const g = crazyEntry(tok, t0 + 9e5, L);
  assert.ok(g && g.recuo >= 15, 'entra na primeira correção com reação');
  assert.equal(crazyEntry({ ...tok, dexId: 'pumpfun' }, t0 + 9e5, L), null);
  assert.equal(crazyEntry({ ...tok, priceUsd: 113 }, t0 + 9e5, L), null); // sem reação ainda
  const st = {}; const logs = [];
  simCrazy({ state: st, tokens: { Z: tok }, cfg: cfgT, now: t0 + 9e5, log: (m) => logs.push(m), solUsd: 140 });
  assert.equal(st.simLouco.open.length, 1);
  // sobe 55% sem força -> vende no +50%
  const t2 = { ...tok, priceUsd: 190, buyRatioH1: 50, candles: [...cs, [t0 + 12e5, 121, 190, 120, 188, 1]] };
  simCrazy({ state: st, tokens: { Z: t2 }, cfg: cfgT, now: t0 + 12e5, log: (m) => logs.push(m), solUsd: 140 });
  assert.equal(st.simLouco.closed[0].why, 'alvo +50%');
  assert.ok(st.simLouco.closed[0].pnlPct > 40);
  // não entra de novo na mesma moeda (só a primeira correção)
  simCrazy({ state: st, tokens: { Z: tok }, cfg: cfgT, now: t0 + 15e5, log: () => {}, solUsd: 140 });
  assert.equal(st.simLouco.open.length, 0);
}

// Regras em teste: maré vermelha e cético (2 stops seguidos = pausa de 45 min)
{
  const now = Date.now();
  const mk = (n, red) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}`, { status: 'aprovada', approvedAt: now - 3600e3, priceChangeH24: i < red ? -20 : 15 }]));
  assert.equal(marketTide(mk(10, 8), now).vermelha, true);
  assert.equal(marketTide(mk(10, 5), now).vermelha, false);
  assert.equal(marketTide(mk(3, 3), now).vermelha, false); // poucas moedas: não decide
  assert.equal(skepticOn([{ why: 'stop', exitAt: now - 10 * 60000 }, { why: 'stop', exitAt: now - 20 * 60000 }], now), true);
  assert.equal(skepticOn([{ why: 'stop', exitAt: now - 60 * 60000 }, { why: 'stop', exitAt: now - 70 * 60000 }], now), false);
  assert.equal(skepticOn([{ why: 'alvo +50%', exitAt: now - 10 * 60000 }, { why: 'stop', exitAt: now - 20 * 60000 }], now), false);
}

// Volume sumiu (saída em teste): no lucro e volume das 2 últimas velas 60%+ abaixo do pico desde a entrada
{
  const t0 = Date.UTC(2026, 10, 16, 23);
  const o = { entry: 100, at: t0 };
  const cs = [[t0, 100, 110, 99, 108, 500], [t0 + 3e5, 108, 125, 107, 120, 900], [t0 + 6e5, 120, 124, 118, 121, 300], [t0 + 9e5, 121, 123, 119, 122, 250]];
  assert.equal(volumeFade({ candles: cs }, o, 122), true);
  assert.equal(volumeFade({ candles: cs }, o, 105), false); // ainda sem lucro de 10%
  assert.equal(volumeFade({ candles: cs.map((x) => [...x.slice(0, 5), 800]) }, o, 122), false); // volume firme
}
if (process.argv.includes('--demo')) {
  state.config = cfg;
  await writeFile(new URL('../docs/demo.json', import.meta.url), JSON.stringify(state));
  console.log('docs/demo.json gerado');
}

// 17/11: venda pela Phantom (rota OKX/CASH) sai com ~0 SOL e o dinheiro chega minutos depois, de outra carteira
{
  const { linkDelayedProceeds } = await import('./api.mjs');
  const t0 = 1_000_000;
  const ops = [{ sig: 'buy', at: t0 - 60000, mint: 'M', tokens: 100, sol: -0.05 }, { sig: 'sell', at: t0, mint: 'M', tokens: -100, sol: -0.00008 }];
  const ins = [
    { sig: 'loanIn', at: t0, sol: 0.05, by: 'FEE', self: false }, { sig: 'loanOut', at: t0, sol: -0.0485, by: 'FEE', self: false }, // empréstimo de taxa: não conta
    { sig: 'pay', at: t0 + 200000, sol: 0.0375, by: 'PAYER', self: false },
  ];
  assert.equal(linkDelayedProceeds(ops, ins), 1);
  assert.equal(ops[1].sol, 0.0375);
  assert.equal(ops[1].linkSig, 'pay');
  assert.equal(linkDelayedProceeds(ops, ins), 0); // não liga duas vezes
}
console.log('Teste do dinheiro de venda que chega depois: ok');

// 17/11: reentrada não barra por aviso de momento (robô vendeu, queda do topo), só por alerta de segurança
{
  const { securityOk } = await import('./autobuy.mjs');
  assert.equal(securityOk({ safety: { level: 'warn', alerts: [{ id: 'vigia', level: 'warn' }, { id: 'preco-topo', level: 'warn' }] } }), true);
  assert.equal(securityOk({ safety: { level: 'warn', alerts: [{ id: 'dev-vendendo', level: 'warn' }] } }), false);
  assert.equal(securityOk({ safety: { level: 'danger', alerts: [{ id: 'liq-caiu', level: 'danger' }] } }), false);
}
console.log('Teste da segurança na reentrada: ok');

// 17/11: entrada em subida saudável (Dow + médias 9/21 + volume), para moedas seguras que não corrigem até a zona (Acrux)
{
  const { trendEntry } = await import('./signals.mjs');
  const mk = (pullback = true) => {
    const c = []; let p = 1, t = 0;
    const push = (o, cl, v) => c.push([t += 300000, o, Math.max(o, cl) * 1.01, Math.min(o, cl) * 0.99, cl, v]);
    for (let w = 0; w < 3; w++) { for (let i = 0; i < 5; i++) { const o = p; p *= 1.04; push(o, p, 1000); } for (let i = 0; i < 3; i++) { const o = p; p *= 0.985; push(o, p, 300); } }
    if (pullback) for (let i = 0; i < 3; i++) { const o = p; p *= 0.99; push(o, p, 300); } else for (let i = 0; i < 3; i++) { const o = p; p *= 1.05; push(o, p, 1000); }
    { const o = p; p *= 1.03; push(o, p, 900); }
    return c;
  };
  assert.ok(trendEntry(mk(), { safety: 'ok', score: 75, rrMin: 2 })?.boa, 'subida saudável com correção até a média: entra');
  assert.equal(trendEntry(mk(), { safety: 'warn', score: 75, rrMin: 2 }), null, 'segurança com alerta: não');
  assert.equal(trendEntry(mk(), { safety: 'ok', score: 60, rrMin: 2 }), null, 'nota abaixo de 70: não');
  assert.equal(trendEntry(mk(false), { safety: 'ok', score: 75, rrMin: 2 }), null, 'sem correção até a média (perseguindo): não');
}
console.log('Teste da subida saudável: ok');

// 17/11: saiu e entrou de novo: preço médio e custo só da operação aberta (JALU)
{
  const { positionFrom } = await import('./analyze.mjs');
  const ops = [
    { at: 1, tokens: 100, sol: -1 }, { at: 2, tokens: -100, sol: 1.2 }, // 1ª operação, fechada
    { at: 3, tokens: 100, sol: -2 },                                      // operação aberta, a 0,02 SOL cada
  ];
  const p = positionFrom(ops, 100, 0.03, 0.03 * 100);
  assert.ok(Math.abs(p.avgPriceSol - 0.02) < 1e-9, 'entrada = só a compra aberta');
  assert.ok(Math.abs(p.openPnlPct - 50) < 1e-6, 'lucro aberto sobre a entrada atual (+50%)');
}
console.log('Teste da entrada por operação: ok');

// Compras falsas (caso Lucia): quase só compra na contagem e o preço caindo
{
  const { fakeBuys } = await import('./signals.mjs');
  assert.ok(fakeBuys({ h1: { buys: 10400, sells: 1387, chg: -18 } }), 'Lucia: 88% compras e -18% na hora');
  assert.equal(fakeBuys({ h1: { buys: 10400, sells: 1387, chg: 25 } }), null, 'compras dominando com o preço subindo é saudável');
  assert.equal(fakeBuys({ m5: { buys: 20, sells: 2, chg: -15 } }), null, 'poucas transações não contam');
  console.log('Teste das compras falsas: ok');
}
// (17/11, JALU) a regra do ganho pelo preço de entrada vive na vigia (watch.mjs): venda parcial não pode virar "caiu 77%"
{
  const src = await readFile(new URL('./watch.mjs', import.meta.url), 'utf8');
  assert.match(src, /avgPx > 0 \? \(px \/ avgPx - 1\) \* 100/, 'a vigia deve medir o ganho pelo preço de entrada');
  console.log('Teste da venda parcial: ok');
}
// (17/11) par novo com pouca liquidez espera 20 min antes de ir ao Radar
{
  const { prefilter } = await import('./analyze.mjs');
  const cfgT = { busca: { idadeMinimaMinutos: 5, idadePoucaLiquidezMin: 20, poucaLiquidezUsd: 20000 }, filtros: { liquidezMinimaUsd: 0, marketCapMinimoUsd: 0, marketCapMaximoUsd: 1e12, volumeH1MinUsd: 0, comprasSobreTotalH1MinPct: 0 } };
  const base = { mcapUsd: 90000, volumeH1: 5000, buyRatioH1: 60 };
  assert.match(prefilter({ ...base, ageMin: 10, liquidityUsd: 15000 }, cfgT).join(), /pouca liquidez/, 'nova e com pouca liquidez espera');
  assert.equal(prefilter({ ...base, ageMin: 25, liquidityUsd: 15000 }, cfgT).length, 0, 'depois de 20 min passa');
  assert.equal(prefilter({ ...base, ageMin: 10, liquidityUsd: 30000 }, cfgT).length, 0, 'com liquidez boa não espera');
  console.log('Teste da espera por pouca liquidez: ok');
}
// (18/11, Pussy) a vigia liga o stop móvel sozinha e confirma em 10 s
{
  const src = await readFile(new URL('./watch.mjs', import.meta.url), 'utf8');
  assert.match(src, /liveOn = !TRo\?\.ativo/, 'a vigia deve ligar o stop móvel ao ver +ativarPct');
  const cfgT = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  assert.equal(cfgT.venda.stopMovel.confirmarSegundos, 10);
  console.log('Teste do stop móvel na vigia: ok');
}
// (18/11, Pussy) o pico da vigia é de cada operação: recompra depois de zerar não herda o pico antigo
{
  const src = await readFile(new URL('./watch.mjs', import.meta.url), 'utf8');
  assert.match(src, /resetPeak\(t, px\)/, 'a vigia deve zerar o pico numa operação nova');
  console.log('Teste do pico por operação: ok');
}

// Regra A (19/11): stop móvel liga com +20% e fica 12% abaixo do maior FECHAMENTO (o pavio não conta)
{
  const T0 = Date.now() - 20 * 60000; const c = [];
  const push = (h, cl) => c.push([T0 + c.length * 60000, cl, h, cl * 0.98, cl, 100]);
  push(1.02, 1); push(1.1, 1.08); push(1.6, 1.15); // pavio até +60%, mas fechou +15%
  const o = { ativarPct: 20, seguirAPartirPct: 20, distanciaPct: 12, minimoTravadoPct: 5, pico: 'fechamento' };
  assert.equal(trailStop(c, { entryPx: 1, entryAt: T0 }, o).ativo, false, 'pavio sozinho não liga o stop');
  push(1.35, 1.3); push(1.32, 1.25);
  const tr = trailStop(c, { entryPx: 1, entryAt: T0 }, o);
  assert.ok(tr.ativo && Math.abs(tr.stop - 1.3 * 0.88) < 1e-9, 'stop 12% abaixo do maior fechamento');
  const cfgA = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  assert.equal(cfgA.venda.stopMovel.pico, 'fechamento');
  const src = await readFile(new URL('./watch.mjs', import.meta.url), 'utf8');
  assert.match(src, /PR\.cpk = Math\.max\(PR\.cpk \|\| 0, PR\.last \|\| 0\)/, 'a vigia deve guardar o maior fechamento de 1 min');
  console.log('Teste da regra A do stop móvel: ok');
}

// Trava "pico já passou" (19/11)
{
  const { peakPassed } = await import('./signals.mjs');
  const now = Date.now(), o = { abaixoPct: 30, minutos: 30 };
  assert.ok(peakPassed(0.6, { px: 1, at: now - 45 * 60000 }, now, o), '40% abaixo do pico de 45 min atrás: trava');
  assert.equal(peakPassed(0.8, { px: 1, at: now - 45 * 60000 }, now, o), null, '20% abaixo: libera');
  assert.equal(peakPassed(0.5, { px: 1, at: now - 10 * 60000 }, now, o), null, 'pico de 10 min atrás: ainda é a correção da alta');
  const cfgP = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  assert.equal(cfgP.sinais.picoPassou.ligado, true);
  const src = await readFile(new URL('./run.mjs', import.meta.url), 'utf8');
  assert.match(src, /fase: 'pico-passou'/, 'a rodada deve travar o sinal');
  console.log('Teste da trava pico já passou: ok');
}

// O que faltou para a Boa entrada (19/11)
{
  const src = await readFile(new URL('./signals.mjs', import.meta.url), 'utf8');
  assert.match(src, /faltou\.push\(`vendas dominando/, 'o sinal deve dizer o que faltou');
  const run = await readFile(new URL('./run.mjs', import.meta.url), 'utf8');
  assert.match(run, /NA ZONA SEM ENTRADA/, 'a rodada deve anotar o motivo');
  console.log('Teste do motivo sem entrada: ok');
}

// 20/11: ajustes da análise de 19/11
{
  const { preBuyBlock, jupOk } = await import('./autobuy.mjs');
  const { linkDelayedProceeds } = await import('./api.mjs');
  const cfgB = { filtros: { devMaxTokensAnteriores: 5, rugcheckScoreMax: 50 }, busca: { jupiter: { organicMin: 50 } } };
  // RugCheck novo antes da compra (caso GTE)
  assert.match(preBuyBlock({ risks: [{ name: 'Creator history of rugged tokens' }] }, cfgB), /histórico de golpes/);
  assert.match(preBuyBlock({ creatorTokens: new Array(31).fill({}) }, cfgB), /já criou 31/);
  assert.match(preBuyBlock({ score_normalised: 76 }, cfgB), /76\/100/);
  assert.equal(preBuyBlock({ creatorTokens: [{}], score_normalised: 20, risks: [{ name: 'Low Liquidity' }] }, cfgB), null);
  assert.equal(preBuyBlock(null, cfgB), null, 'sem relatório segue');
  // organic score mínimo só para quem veio só pela Jupiter
  assert.equal(jupOk({ soJupiter: true, jup: { organicMax: 43 } }, cfgB), false);
  assert.equal(jupOk({ soJupiter: true, jup: { organicMax: 61 } }, cfgB), true);
  assert.equal(jupOk({ jup: { organicMax: 10 } }, cfgB), true);
  // venda paga em CASH: aluguel negativo na venda e pagamento 53 min depois (GTA6IRL, OGTA)
  const t0 = 2_000_000;
  const ops = [{ sig: 'b1', at: t0 - 180000, mint: 'G', tokens: 100, sol: -0.0273 }, { sig: 's1', at: t0, mint: 'G', tokens: -100, sol: -0.0015 },
    { sig: 'b2', at: t0 + 3600000, mint: 'O', tokens: 50, sol: -0.0138 }, { sig: 's2', at: t0 + 5000000, mint: 'O', tokens: -50, sol: 0 }];
  const ins = [{ sig: 'p1', at: t0 + 660000, sol: 0.0201, by: 'PAY', self: false }, { sig: 'p2', at: t0 + 5000000 + 53 * 60000, sol: 0.0132, by: 'PAY', self: false }];
  assert.equal(linkDelayedProceeds(ops, ins), 2);
  assert.equal(ops[1].sol, 0.0201); assert.equal(ops[3].sol, 0.0132);
  // depósito grande da mesma carteira não vira pagamento de venda pequena
  const ops2 = [{ sig: 'b', at: t0 - 60000, mint: 'X', tokens: 10, sol: -0.027 }, { sig: 's', at: t0, mint: 'X', tokens: -10, sol: 0 }];
  assert.equal(linkDelayedProceeds(ops2, [{ sig: 'dep', at: t0 + 600000, sol: 0.203, by: 'PAY', self: false }]), 0);
}
console.log('Teste dos ajustes de 20/11 (RugCheck antes da compra, organic da Jupiter, CASH): ok');

// 20/11: entrada rápida (vigia de entrada, só simulação)
{
  const { addTick, addLiq, rapidSignal, rapidExit, moveOf } = await import('./rapida.mjs');
  const M = 60000, t0 = Math.floor(1_800_000_000_000 / M) * M;
  // subida de 100 para 200 nas velas de 5 min depois da aprovação
  const candles = [];
  for (let i = 0; i < 8; i++) { const p = 100 + i * 14; candles.push([t0 + i * 5 * M, p, p + 14, p - 2, p + 14, 1000]); }
  const tok = { mint: 'R', symbol: 'RAP', status: 'aprovada', score: 75, approvedAt: t0, candles, dexId: 'raydium' };
  // depois correção até ~150 (fundo) e reação no 1 min
  const base1 = t0 + 45 * M; const bars = [];
  const seq = [[170, 172, 165, 166], [166, 167, 152, 153], [153, 156, 150, 155], [155, 162, 154, 161]];
  seq.forEach((b, i) => bars.push([base1 + i * M, ...b]));
  const liq = []; for (let i = 0; i < 8; i++) liq.push([base1 - 4 * M + i * 30000, 30000]);
  const now = base1 + 4 * M + 5000;
  const mkt = { priceUsd: 161, liquidityUsd: 30000, periods: { m5: { buys: 60, sells: 40, chg: 3 } } };
  const mv = moveOf(tok, bars, now);
  assert.ok(mv.peak >= 200 && mv.base <= 100, 'mede a subida');
  const g = rapidSignal(tok, bars, liq, mkt, now, {}, {});
  assert.ok(g.ok, 'entra na correção de ~50% com reação: ' + g.motivo);
  assert.ok(g.recuo > 38 && g.recuo < 62);
  // sem reação (última vela vermelha) não entra
  const bars2 = bars.map((b) => [...b]); bars2[3] = [base1 + 3 * M, 155, 156, 151, 152];
  assert.equal(rapidSignal(tok, bars2, liq, { ...mkt, priceUsd: 152 }, now, {}, {}).ok, false);
  // liquidez saindo não entra
  const liq2 = liq.map(([t, v], i) => [t, i < 4 ? 30000 : 24000]);
  assert.match(rapidSignal(tok, bars, liq2, mkt, now, {}, {}).motivo, /liquidez caiu/);
  // vendas dominando não entra
  assert.match(rapidSignal(tok, bars, liq, { ...mkt, periods: { m5: { buys: 30, sells: 50, chg: 1 } } }, now, {}, {}).motivo, /vendas/);
  // correção funda (fundo em 110) não entra
  const bars3 = bars.map((b) => [...b]); bars3[1] = [base1 + M, 166, 167, 110, 120]; bars3[2] = [base1 + 2 * M, 120, 125, 118, 124]; bars3[3] = [base1 + 3 * M, 124, 132, 122, 131];
  assert.match(rapidSignal(tok, bars3, liq, { ...mkt, priceUsd: 131 }, now, {}, {}).motivo, /funda/);
  // saídas
  const o = { entry: 100, at: now };
  assert.equal(rapidExit({ ...o }, 84, [], liq, now + 60000, {}).why, 'stop');
  assert.equal(rapidExit({ ...o }, 201, [], liq, now + 60000, {}).why, 'alvo');
  const ob = { ...o }; const bb = [[Math.floor(now / M) * M + M, 100, 131, 100, 130]];
  assert.equal(rapidExit(ob, 125, bb, liq, Math.floor(now / M) * M + 2 * M + 1000, { stopMovel: { ativarPct: 20, distanciaPct: 12 } }), null);
  assert.equal(rapidExit(ob, 113, bb, liq, Math.floor(now / M) * M + 2 * M + 2000, { stopMovel: { ativarPct: 20, distanciaPct: 12 } }).why, 'stop móvel');
  // velas de 1 min a partir dos preços
  const b = []; addTick(b, 10, t0); addTick(b, 12, t0 + 20000); addTick(b, 9, t0 + 40000); addTick(b, 11, t0 + M + 1000);
  assert.deepEqual(b[0], [t0, 10, 12, 9, 9]); assert.equal(b.length, 2);
  assert.equal(addLiq([], 0, t0).length, 0);
}
console.log('Teste da entrada rápida: ok');

// 20/11: uma moeda com "limite de consultas" no GeckoTerminal não pode travar as velas das outras (caso ANGSTIPAN)
{
  const tNow = now + 300 * min;
  const st2 = JSON.parse(JSON.stringify(state));
  const toks = Object.values(st2.tokens).filter((t) => t.pairAddress);
  for (const t of toks) { t.status = 'aprovada'; t.candlesAt = tNow - 60 * min; t.held = false; }
  const bad = toks.find((t) => t.symbol === 'BEBE'); // continua aprovada depois da análise da rodada
  assert.ok(bad, 'moeda de teste BEBE');
  bad.candlesAt = tNow - 120 * min; // a mais velha: primeira da fila
  let calls = 0;
  const api2 = { ...api, getCandlesFor: async (mint) => {
    calls++;
    if (mint === bad.mint) { const e = new Error('429 limite de consultas'); e.rateLimited = true; throw e; }
    const c = await api.getCandles('x' + mint); c.src = 'jup'; return c;
  } };
  const out = await runOnce({ api: api2, cfg, state: st2, now: tNow });
  const after = Object.values(out.tokens);
  assert.ok(after.find((t) => t.mint === bad.mint)?.candlesFailAt === tNow, 'a moeda com 429 fica de castigo 30 min');
  assert.ok(after.some((t) => t.mint !== bad.mint && t.candlesAt === tNow), 'as outras moedas recebem velas novas na mesma rodada');
}
console.log('Teste das velas com limite de consultas: ok');

// 20/11: tendência de baixa (regra em teste, só marca)
{
  const { downtrend } = await import('./tendencia.mjs');
  const T0 = 1_800_000_000_000, V = 5 * 60000;
  const mk = (arr) => arr.map(([o, h, l, c], i) => [T0 + i * V, o, h, l, c, 100]);
  // subida e depois escada: cada vela fecha mais baixo
  const up = [[10, 11, 9.8, 11], [11, 12, 10.8, 12], [12, 13, 11.8, 13], [13, 14, 12.8, 14]];
  const escada = [[14, 14.2, 13.4, 13.5], [13.5, 13.6, 12.9, 13], [13, 13.1, 12.4, 12.5], [12.5, 12.6, 11.9, 12], [12, 12.1, 11.4, 11.5], [11.5, 11.6, 10.9, 11]];
  const d = downtrend(mk([...up, ...escada]));
  assert.ok(d?.escada, 'escada de queda marcada');
  // queda parou: vela fecha acima das 2 máximas anteriores sem fundo novo
  assert.equal(downtrend(mk([...up, ...escada, [11, 12.8, 11, 12.7]])), null, 'reversão libera');
  // correção lateral (sobe e desce) não marca
  const lateral = [[14, 14.2, 13.4, 13.6], [13.6, 14, 13.5, 13.9], [13.9, 14, 13.3, 13.4], [13.4, 13.9, 13.3, 13.8], [13.8, 13.9, 13.2, 13.3], [13.3, 13.8, 13.2, 13.7]];
  assert.equal(downtrend(mk([...up, ...lateral])), null, 'lateral não marca');
  // suporte em 12 tocado 2 vezes e rompido
  const base = [[12.5, 13, 12, 12.6], [12.6, 13, 12.3, 12.8], [12.8, 13, 12.4, 12.7], [12.7, 13, 12.5, 12.9], [12.9, 13.1, 12.02, 12.5], [12.5, 13, 12.4, 12.9], [12.9, 13.2, 12.6, 13], [13, 13.3, 12.7, 13.1], [13.1, 13.3, 12.8, 12.9], [12.9, 13.1, 12.5, 12.6], [12.6, 12.7, 11.6, 11.7]];
  const sp = downtrend(mk(base));
  assert.ok(sp?.suporte && Math.abs(sp.suporte - 12) < 0.1, 'suporte rompido marcado: ' + JSON.stringify(sp));
  // a simulação guarda a marca e conta em stats.regras
  const { simStep } = await import('./sim.mjs');
  assert.equal(typeof simStep, 'function');
}
console.log('Teste da tendência de baixa: ok');

// Reprovação manual pelo painel (21/11)
{
  const { mkdtemp } = await import("node:fs/promises"); const os = await import("node:os"); const path = await import("node:path");
  process.env.FARO_PUSH_DIR = await mkdtemp(path.join(os.tmpdir(), 'faro-man-'));
  const M = await import('./manual.mjs?t=' + Date.now());
  const mint = '7bCiddGLe5aM8HE2pigT9jsqkmC1HSPxyXN6GkHEpump';
  await M.reprovar(mint, 'OGTA');
  assert.ok((await M.lerReprovadas())[mint], 'grava a moeda reprovada');
  await assert.rejects(M.reprovar('../../etc/passwd'), /inválido/);
  await M.desfazer(mint);
  assert.equal((await M.lerReprovadas())[mint], undefined, 'desfazer tira da lista');
  const run = await readFile(new URL('./run.mjs', import.meta.url), 'utf8');
  assert.match(run, /Reprovada por você no painel/);
  console.log('Teste da reprovação manual: ok');
}

// Perfil Segurar (21/11)
{
  const { PROFILE_RE, profileCfg } = await import('./autobuy.mjs');
  assert.equal(PROFILE_RE.exec('faro:perfil=segurar')?.[1], 'segurar');
  const cfgS = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  const seg = profileCfg(cfgS, 'segurar');
  assert.equal(seg.segurar.alvoPct, 150); assert.equal(seg.segurar.ligado, true);
  const { simStep } = await import('./sim.mjs');
  const now = Date.now(), st = { simSeg: { open: [{ mint: 'M', symbol: 'M', at: now - 3600000, entry: 1, stop: 0.85, sol: 0.05 }], closed: [], startedAt: now } };
  // caiu 60%: no Segurar não sai
  simStep({ state: st, key: 'simSeg', tokens: { M: { mint: 'M', priceUsd: 0.4, candles: [[now - 300000, 0.5, 0.5, 0.4, 0.4, 1]] } }, candidates: [], cfg: seg, now, log: () => {} });
  assert.equal(st.simSeg.open.length, 1, 'sem stop no Segurar');
  // chegou a +150%: sai no alvo
  simStep({ state: st, key: 'simSeg', tokens: { M: { mint: 'M', priceUsd: 2.6, candles: [[now, 2, 2.6, 2, 2.6, 1]] } }, candidates: [], cfg: seg, now: now + 60000, log: () => {} });
  assert.equal(st.simSeg.open.length, 0); assert.match(st.simSeg.closed[0].why, /alvo \+150%/);
  const w = await readFile(new URL('./watch.mjs', import.meta.url), 'utf8');
  assert.match(w, /if \(SEGt\) \{/, 'a vigia deve pular tudo nas posições do Segurar');
  console.log('Teste do perfil Segurar: ok');
}

// Alvo do Segurar moeda por moeda (21/11)
{
  const { mkdtemp } = await import("node:fs/promises"); const os = await import("node:os"); const path = await import("node:path");
  process.env.FARO_PUSH_DIR = await mkdtemp(path.join(os.tmpdir(), 'faro-seg-'));
  const M = await import('./manual.mjs?seg=' + Date.now());
  const mint = '7bCiddGLe5aM8HE2pigT9jsqkmC1HSPxyXN6GkHEpump';
  await M.definirSegurar(mint, 200);
  const esc = await M.lerSegurar();
  assert.equal(M.segurarDe({ mint, segurar: { desde: Date.now() - 60000, alvoPct: 150 } }, esc).alvoPct, 200, 'escolha do painel muda o alvo');
  assert.equal(M.segurarDe({ mint }, esc).alvoPct, 200, 'vale para compra manual');
  await M.definirSegurar(mint, 0);
  assert.equal(M.segurarDe({ mint, segurar: { desde: 1, alvoPct: 150 } }, await M.lerSegurar()), null, 'Normal volta às regras');
  await M.definirSegurar(mint, 500); assert.equal(M.segurarDe({ mint }, await M.lerSegurar()).alvoPct, 500, '+500% vale');
  await M.definirSegurar(mint, M.INFINITO); assert.equal(M.segurarDe({ mint }, await M.lerSegurar()).alvoPct, 999, 'Infinito vale');
  await assert.rejects(M.definirSegurar(mint, 250), /inválido/);
  console.log('Teste do alvo do Segurar por moeda: ok');
}

// Preço do SOL absurdo (par que não é contra SOL) não estraga o resultado (25/11, Zolana)
{
  const { positionFrom } = await import('./analyze.mjs');
  const ops = [{ at: 1, tokens: 1000, sol: -0.0015 }, { at: 2, tokens: -1000, sol: 0.0012 }];
  const p = positionFrom(ops, 0, 1e-12, 0.0002, 150); // par contra outra moeda: priceUsd/priceNative = 2e8
  assert.ok(Math.abs(p.receivedUsd - 0.18) < 1e-6, 'usa o preço de referência do SOL');
  assert.ok(p.pnlPct < 0, 'resultado negativo, não milhões de %');
  console.log('Teste do preço do SOL absurdo: ok');
}

// Carteiras seguidas editadas pelo painel (26/11)
{
  const { mkdtemp } = await import("node:fs/promises"); const os = await import("node:os"); const path = await import("node:path");
  process.env.FARO_PUSH_DIR = await mkdtemp(path.join(os.tmpdir(), 'faro-sg-'));
  const M = await import('./manual.mjs?sg=' + Date.now());
  const pad = [{ endereco: 'Agir746nCrbvqHCjpy4zSb1EmAHuh1Pbhzn4fSbtwz6a', apelido: 'Carteira 1' }];
  assert.equal((await M.lerSeguidas(pad)).length, 1, 'sem arquivo usa o config');
  await M.salvarSeguida('Agir746nCrbvqHCjpy4zSb1EmAHuh1Pbhzn4fSbtwz6a', 'Baleia', pad);
  await M.salvarSeguida('7bCiddGLe5aM8HE2pigT9jsqkmC1HSPxyXN6GkHEpump', 'Outra', pad);
  let l = await M.lerSeguidas(pad);
  assert.equal(l.length, 2); assert.equal(l[0].apelido, 'Baleia');
  l = await M.removerSeguida('Agir746nCrbvqHCjpy4zSb1EmAHuh1Pbhzn4fSbtwz6a', pad);
  assert.equal(l.length, 1);
  await assert.rejects(M.salvarSeguida('x', 'y', pad), /inválido/);
  console.log('Teste das carteiras seguidas: ok');
}

// 29/11: Radar de carteiras. Compra e venda de carteira seguida viram eventos (seguirLog e t.seguidaEv), com o
// resultado dela na venda; venda de moeda que o Faro não viu ela comprar é ignorada; sugeridas entram uma vez só
{
  const { mkdtemp } = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  process.env.FARO_PUSH_DIR = await mkdtemp(path.join(os.tmpdir(), 'faro-cw-'));
  const M = await import('./manual.mjs?cw=' + Date.now());
  const W = 'nnnLxEzVBJNaC7ZFCDeQTjFv4gCVGq1sS9Q6u6oPSUA', MINT_A = '7bCiddGLe5aM8HE2pigT9jsqkmC1HSPxyXN6GkHEpump', MINT_B = 'fz4TjLRCLStGixFzqNqZqwimvCYzZW2yqXxQfhRpump';
  let l = await M.incluirSeguidas([{ endereco: W, apelido: 'nnnL' }], []);
  assert.equal(l.length, 1, 'sugerida entra');
  await M.removerSeguida(W, []);
  l = await M.incluirSeguidas([{ endereco: W, apelido: 'nnnL' }], []);
  assert.equal(l.length, 0, 'sugerida excluída pela Kerah não volta');
  await M.salvarSeguida(W, 'nnnL', []);
  l = await M.salvarSeguida(W, undefined, [], false);
  assert.equal(l[0].ligado, false, 'pausar'); assert.equal(l[0].apelido, 'nnnL', 'pausar não apaga o apelido');
  await M.salvarSeguida(W, undefined, [], true);

  const T = 1_800_000_000_000;
  let fase = 0;
  const api3 = { ...api, getFatiaDev: async () => 1.5, lerSeguidas: M.lerSeguidas, incluirSeguidas: M.incluirSeguidas, lerAnalisar: M.lerAnalisar, getFollowedBuys: async () => {
    fase++;
    if (fase === 1) return { buys: [{ sig: 's1', at: T, mint: MINT_A, tokens: 1000, sol: -1 }], sells: [{ sig: 's0', at: T - 1, mint: MINT_B, tokens: -5, sol: 2 }], lastSig: 's1' };
    if (fase === 2) return { buys: [], sells: [{ sig: 's2', at: T + 60000, mint: MINT_A, tokens: -1000, sol: 1.5 }], lastSig: 's2' };
    return { buys: [], sells: [], lastSig: 's2' };
  } };
  let st3 = await runOnce({ api: api3, cfg: { ...cfg, seguir: { carteiras: [] } }, state: {}, now: T });
  assert.equal(st3.seguirLog.length, 1, 'só a compra (a venda da moeda B não tinha compra vista)');
  assert.equal(st3.tokens[MINT_A].seguidaEv[0].tipo, 'compra');
  assert.equal(st3.tokens[MINT_A].devLido?.pct, 1.5, '24/12: moeda da seguida tem a fatia do dev lida (sem isso o painel esconde)');
  assert.equal(st3.tokens[MINT_A].status, 'seguida', 'moeda de carteira seguida não entra na análise sozinha');
  st3 = await runOnce({ api: api3, cfg: { ...cfg, seguir: { carteiras: [] } }, state: st3, now: T + 120000 });
  const v = st3.seguirLog[0];
  assert.equal(v.tipo, 'venda'); assert.equal(v.resultadoPct, 50, 'pôs 1 SOL, tirou 1,5 SOL = +50%');
  assert.equal(st3.tokens[MINT_A].seguidaEv.length, 2);
  st3 = await runOnce({ api: api3, cfg: { ...cfg, seguir: { carteiras: [] } }, state: st3, now: T + 240000 });
  assert.equal(st3.seguirLog.length, 2, 'não repete eventos');
  assert.equal(st3.tokens[MINT_A].status, 'seguida', 'continua sem análise');
  await M.pedirAnalise(MINT_A, 'TESTE');
  st3 = await runOnce({ api: api3, cfg: { ...cfg, seguir: { carteiras: [] } }, state: st3, now: Date.now() + 1000 });
  assert.notEqual(st3.tokens[MINT_A].status, 'seguida', 'botão Analisar manda para a análise');
  assert.ok(st3.tokens[MINT_A].analisePedida > 0);
  // Aviso só com liquidez travada e não zerada
  const C1 = 'Agir746nCrbvqHCjpy4zSb1EmAHuh1Pbhzn4fSbtwz6a', C2 = 'H9kuqGKNYgPFYCA17uUTkaqXGum7MK8y1GwbS7cxsjDg', C3 = 'FxPeUcKhAst5dTyELKk7aMHKLLP1BCxw6eynCKRQJfzx';
  const base = (dexId, liquidityUsd) => ({ status: 'seguida', firstSeen: T, symbol: dexId.toUpperCase(), priceUsd: 0.001, dexId, liquidityUsd, seguida: { at: Date.now() } });
  let f4 = 0;
  const api4 = { ...api3, getRugReport: async () => ({ markets: [{ lp: { lpLockedPct: 10 } }], topHolders: [] }), getFollowedBuys: async () => (f4++ ? { buys: [], sells: [], lastSig: 'z' } : { buys: [C1, C2, C3].map((m, i) => ({ sig: 'b' + i, at: Date.now(), mint: m, tokens: 10, sol: -0.5 })), sells: [], lastSig: 'z' }) };
  const st4 = { seguir: { [W]: { lastSig: 'x' } }, tokens: { [C1]: { mint: C1, ...base('pumpswap', 8000) }, [C2]: { mint: C2, ...base('pumpswap', 50) }, [C3]: { mint: C3, ...base('raydium', 9000) } } };
  const out4 = await runOnce({ api: api4, cfg: { ...cfg, seguir: { carteiras: [] } }, state: st4, now: Date.now() });
  const av = (m) => out4.seguirLog.find((x) => x.mint === m)?.aviso;
  assert.equal(av(C1), 'ok', 'PumpSwap com liquidez: avisa');
  assert.equal(av(C2), 'silencio', 'liquidez zerada: não avisa');
  assert.equal(av(C3), 'silencio', 'liquidez 10% travada: não avisa');
  // Moeda que veio de carteira seguida e entrou no Radar pela análise do Faro: avisa uma vez (com som no painel)
  {
    const M6 = C1, st6 = { tokens: { [M6]: { mint: M6, ...base('pumpswap', 8000), veioSeguida: true, status: 'aprovada', approvedAt: Date.now(), score: 80 } } };
    const out6 = await runOnce({ api: { ...api4, getFollowedBuys: async () => ({ buys: [], sells: [], lastSig: 'z' }) }, cfg: { ...cfg, seguir: { carteiras: [] } }, state: st6, now: Date.now() });
    const t6 = out6.tokens[M6];
    if (t6.status === 'aprovada') assert.ok(t6.analiseRes?.txt.startsWith('Aprovada'), 'resultado da análise automática registrado');
  }
  // Botão Analisar numa moeda que a carteira acabou de comprar (com mercado): passa pela análise e dá resultado
  {
    const SX = '5XLd1gTd8TLQwUf83JZDNyACdE9jzBrbtiTrF5K83FEo';
    market[SX] = [pair(SX, 'SEGX', {})]; reports[SX] = report();
    let f7 = 0;
    const api7 = { ...api, lerSeguidas: M.lerSeguidas, incluirSeguidas: M.incluirSeguidas, lerAnalisar: M.lerAnalisar, getSolanaCandidates: async () => [],
      getFollowedBuys: async () => (f7++ ? { buys: [], sells: [], lastSig: 'z' } : { buys: [{ sig: 'sx1', at: Date.now(), mint: SX, tokens: 10, sol: -0.5 }], sells: [], lastSig: 'z' }) };
    let st7 = await runOnce({ api: api7, cfg: { ...cfg, seguir: { carteiras: [] } }, state: { seguir: { [W]: { lastSig: 'x' } } }, now: Date.now() });
    assert.equal(st7.tokens[SX].status, 'seguida');
    await M.pedirAnalise(SX, 'SEGX');
    st7 = await runOnce({ api: api7, cfg: { ...cfg, seguir: { carteiras: [] } }, state: st7, now: Date.now() + 2000 });
    assert.ok(!['nova', 'seguida'].includes(st7.tokens[SX].status), `analisada de verdade (status ${st7.tokens[SX].status})`);
    assert.ok(st7.tokens[SX].analiseRes?.txt, 'resultado da análise para o aviso');
    delete market[SX]; delete reports[SX];
  }
  // Curva da pump.fun: DexScreener não informa liquidez. Não é "Liquidez baixa ($0)"
  {
    const { summarizeMarket: sm, prefilter: pf } = await import('./analyze.mjs');
    const p0 = pair('CURVA', 'CURVA', {}); p0.dexId = 'pumpfun'; delete p0.liquidity;
    const mc = sm([p0], now);
    assert.ok(mc.naCurva, 'na curva');
    const rz = pf(mc, cfg);
    assert.ok(rz.some((r) => /curva da pump/.test(r)) && !rz.some((r) => /Liquidez baixa/.test(r)), 'motivo da curva, não liquidez $0');
    const p1 = pair('ZERO', 'ZERO', { liq: 0 }); p1.dexId = 'pumpswap';
    assert.ok(pf(sm([p1], now), cfg).includes('Liquidez zerada ($0)'), 'zerada de verdade');
  }
  console.log('Teste do Radar de carteiras: ok');
}

// 29/11 (Freaky Nailong): compra na curva da pump.fun com a taxa da carteira paga em SOL embrulhado. O valor da compra é o
// SOL que saiu (~0,0105), não a taxa (0,00012) que passou pelo SOL embrulhado
{
  const { parseOps } = await import('./api.mjs');
  const OWN = '9czVe1AQeeyg9UTueaAazcnTxkJM5q5AhEE99aR9jLsb', WS = 'So11111111111111111111111111111111111111112', TOK = 'GAdJZmV9ZYCCwKWNTNDMajf9rL8UWnBjidoXcYndpump';
  const tx = {
    transaction: { message: { accountKeys: [OWN, 'wsolAcc', 'tokAcc', 'feeAcc', 'curve'].map((pubkey) => ({ pubkey })), instructions: [] } },
    meta: {
      fee: 5000, preBalances: [1_000_000_000, 0, 0, 0, 0], postBalances: [1_000_000_000 - 10_500_000 - 2_039_280 - 5000, 0, 2_039_280, 0, 0],
      preTokenBalances: [{ accountIndex: 1, mint: WS, owner: OWN, uiTokenAmount: { uiAmount: 0.00012, amount: '120000' } }],
      postTokenBalances: [{ accountIndex: 1, mint: WS, owner: OWN, uiTokenAmount: { uiAmount: 0, amount: '0' } }, { accountIndex: 2, mint: TOK, owner: OWN, uiTokenAmount: { uiAmount: 1800, amount: '1800000000' } }],
      innerInstructions: [{ instructions: [{ program: 'spl-token', parsed: { type: 'transfer', info: { source: 'wsolAcc', destination: 'feeAcc', amount: '120000' } } }] }],
    },
  };
  const [op] = parseOps(tx, OWN, 'sigF');
  assert.ok(op && op.tokens === 1800, 'compra lida');
  assert.ok(Math.abs(op.sol + 0.01062) < 0.0005, `valor da compra é o SOL que saiu, não a taxa (${op.sol})`);
  console.log('Teste da compra na curva com taxa em SOL embrulhado: ok');
}

// 29/11: chave "Buscar moedas novas" pausada: não procura candidatas nem analisa as que estão esperando
{
  let chamou = 0;
  const apiB = { ...api, lerBusca: async () => ({ pausada: true, at: 1 }), getSolanaCandidates: async () => { chamou++; return []; } };
  const stB = await runOnce({ api: apiB, cfg, state: {}, now });
  assert.equal(chamou, 0, 'busca pausada não procura moedas novas');
  assert.equal(Object.keys(stB.tokens || {}).length, 0, 'nenhuma moeda nova entrou');
  assert.equal(stB.buscaPausada, 1);
  console.log('Teste da busca pausada: ok');
}

// 29/11 (Spud): perfil Segurar ligado vale para a compra feita à mão (antes só as do robô)
{
  const MX = 'EXTRA';
  market[MX] = [pair(MX, 'EXTRA', { price: 0.5 })]; reports[MX] = report();
  const apiS = { ...api, getWalletHoldings: async () => [{ mint: MX, amount: 30, decimals: 6 }], lerSegurar: async () => ({}) };
  const T0 = Date.now();
  const cfgS = { ...cfg, carteira: { ...cfg.carteira, enderecoPublico: 'MinhaCarteiraPublica111' } };
  const stS = await runOnce({ api: apiS, cfg: cfgS, state: { perfil: { name: 'segurar', at: T0 - 60000, sig: 'p' } }, now: T0 });
  assert.ok(stS.tokens[MX]?.held, 'na carteira');
  assert.ok(stS.tokens[MX]?.segurar?.alvoPct > 0, `compra à mão com o perfil Segurar entra no Segurar (${JSON.stringify(stS.tokens[MX]?.segurar)})`);
  const stN = await runOnce({ api: { ...apiS, lerSegurar: async () => ({ [MX]: { alvoPct: 0, at: T0 } }) }, cfg: cfgS, state: { perfil: { name: 'segurar', at: T0 - 60000, sig: 'p' } }, now: T0 });
  assert.ok(!stN.tokens[MX]?.segurar, '"Normal" escolhido na moeda continua valendo');
  console.log('Teste do Segurar em compra à mão: ok');
}

// 30/11: aprovada pela checagem própria (RugCheck fora). Quando o RugCheck volta e reprova, sai do Radar
{
  const MR = 'RECHK';
  market[MR] = [pair(MR, 'RECHK', { price: 0.001 })];
  reports[MR] = report({ risks: [{ name: 'Creator history of rugged tokens', level: 'danger' }], insiders: 40 });
  const T0 = Date.now();
  const stR = await runOnce({ api: { ...api, getSolanaCandidates: async () => [] }, cfg: { ...cfg, carteira: { ...cfg.carteira, enderecoPublico: '' } },
    state: { recheckProprio30: 1, tokens: { [MR]: { mint: MR, symbol: 'RECHK', status: 'aprovada', rugProprio: true, _rugAt: 0, approvedAt: T0 - 3600000, firstSeen: T0 - 7200000, entryPriceUsd: 0.001, pairAddress: MR + '-pair' } } }, now: T0 });
  assert.equal(stR.tokens[MR].status, 'reprovada', `saiu do Radar (${stR.tokens[MR].status}: ${stR.tokens[MR].reasons})`);
  assert.ok(/Rechecada no RugCheck/.test(stR.tokens[MR].reasons[0]));
  console.log('Teste da rechecagem no RugCheck: ok');
}

// 30/11: scalp (só simulação): sinal na queda com repique e custo de verdade
{
  const { scalpSignal, scalpCost, scalpExit } = await import('./rapida.mjs');
  const T0 = 1_000_000_000_000, tk = [100, 101, 100, 96, 94, 93, 95].map((p, i) => [T0 + i * 10000, p]);
  const mkt = { periods: { m5: { buys: 30, sells: 30 } } };
  const g = scalpSignal(tk, mkt, T0 + 60000, {});
  assert.ok(g.ok, JSON.stringify(g));
  assert.ok(!scalpSignal(tk, { periods: { m5: { buys: 5, sells: 5 } } }, T0 + 60000, {}).ok, 'pouco movimento não entra');
  const c = scalpCost('pumpfun', 0.05, {});
  assert.ok(Math.abs(c.lado - (0.0125 + 0.015 + 0.01)) < 1e-9, 'custo por lado na curva');
  const net = (1.08) * (1 - c.lado) / (1 + c.lado) - 1;
  assert.ok(net < 0.01, `+8% na curva com 0,05 SOL quase não sobra (${(net * 100).toFixed(1)}%)`);
  assert.equal(scalpExit({ entry: 1, at: T0 }, 1.09, T0 + 1000, {}).why, 'alvo');
  assert.equal(scalpExit({ entry: 1, at: T0 }, 1.0, T0 + 11 * 60000, {}).why, 'tempo');
  console.log('Teste do scalp: ok');
}

// 30/11 (pedido da Kerah, Chadmas): volume de robô reprova
{
  const cfgV = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  const P = (m5, h1) => ({ periods: { m5, h1, h6: { buys: 0, sells: 0, vol: 0 } } });
  assert.ok(volumeRobo(P({ buys: 1765, sells: 3, vol: 333 }, { buys: 3000, sells: 100, vol: 40000 }), cfgV), 'Chadmas: 1.768 transações com US$ 333');
  assert.equal(volumeRobo(P({ buys: 0, sells: 0, vol: 0 }, { buys: 3000, sells: 700, vol: 0 }), cfgV), null, 'volume $0 é falha de dado');
  assert.equal(volumeRobo(P({ buys: 120, sells: 80, vol: 15000 }, { buys: 1500, sells: 1200, vol: 260000 }), cfgV), null);
  const nat = Array.from({ length: 300 }, (_, i) => ({ usd: 1 + ((i * 37) % 400), from: `w${i}` }));
  assert.equal(tradesRobo(nat, cfgV), null);
  const rep = [...nat.slice(0, 180), ...Array.from({ length: 120 }, (_, i) => ({ usd: [687, 122, 50][i % 3] + (i % 2), from: ['A', 'B', 'C'][i % 3] }))];
  assert.ok(tradesRobo(rep, cfgV), 'mesma carteira repetindo 687/122');
  console.log('Teste do volume de robô: ok');
}

// 30/11 (pedido da Kerah): lista negra
{
  const { golpeCheck } = await import('./analyze.mjs');
  const L = { DEV1: { papel: 'dev', moedas: [{ sym: 'RSI' }] }, DUMP1: { papel: 'despejo', moedas: [{ sym: 'RSI' }] }, DUMP2: { papel: 'despejo', moedas: [{ sym: 'RSI' }] } };
  assert.ok(/Dev já fez golpe/.test(golpeCheck({ creator: 'DEV1', holders: [] }, L)));
  assert.ok(/2 carteiras de despejo/.test(golpeCheck({ creator: 'X', holders: [{ owner: 'DUMP1', pct: 0.8 }, { owner: 'DUMP2', pct: 0.7 }, { owner: 'Y', pct: 5 }] }, L)));
  assert.equal(golpeCheck({ creator: 'X', holders: [{ owner: 'DUMP1', pct: 0.6 }] }, L), null, 'só 0,6% não basta');
  assert.equal(golpeCheck({ creator: 'X', holders: [{ owner: 'Z', pct: 9 }] }, L), null);
  console.log('Teste da lista negra: ok');
}

// 10/12 (pedido da Kerah, caso NOVA): primeira fatia da carteira da lista negra
{
  const { primeiraFatia } = await import('./analyze.mjs');
  const L = { DUMP1: { papel: 'despejo', moedas: [{ sym: 'AMERICA', mint: 'MINTA' }] } };
  const reg = {};
  // 1ª leitura: só registra o pico, sem alerta
  assert.equal(primeiraFatia({ holders: [{ owner: 'DUMP1', pct: 3.87 }] }, L, reg, 5, 'MINTN').length, 0);
  assert.equal(reg.DUMP1.picoPct, 3.87);
  // oscilação pequena (2% do saldo dela): sem alerta
  assert.equal(primeiraFatia({ holders: [{ owner: 'DUMP1', pct: 3.79 }] }, L, reg, 5, 'MINTN').length, 0);
  // ela comprou mais: o pico sobe e continua sem alerta
  assert.equal(primeiraFatia({ holders: [{ owner: 'DUMP1', pct: 4.10 }] }, L, reg, 5, 'MINTN').length, 0);
  assert.equal(reg.DUMP1.picoPct, 4.10);
  // primeira fatia (caso NOVA: −8,9% do que ela tinha): alerta uma vez só
  const ev = primeiraFatia({ holders: [{ owner: 'DUMP1', pct: 3.74 }] }, L, reg, 5, 'MINTN');
  assert.equal(ev.length, 1); assert.equal(ev[0].sumiu, false); assert.ok(ev[0].vendeuPct > 8 && ev[0].vendeuPct < 10);
  assert.equal(primeiraFatia({ holders: [{ owner: 'DUMP1', pct: 2.50 }] }, L, reg, 5, 'MINTN').length, 0, 'segunda fatia não repete o alerta');
  // sumiu dos maiores donos sem alerta prévio: alerta como despejo quase total
  const reg2 = {};
  primeiraFatia({ holders: [{ owner: 'DUMP1', pct: 2.00 }] }, L, reg2, 5, 'MINTN');
  const ev2 = primeiraFatia({ holders: [{ owner: 'Y', pct: 5 }] }, L, reg2, 5, 'MINTN');
  assert.equal(ev2.length, 1); assert.equal(ev2[0].sumiu, true);
  // carteira fora da lista e moeda do próprio golpe: nada
  const reg3 = {};
  assert.equal(primeiraFatia({ holders: [{ owner: 'Z', pct: 9 }] }, L, reg3, 5, 'MINTN').length, 0);
  assert.equal(primeiraFatia({ holders: [{ owner: 'DUMP1', pct: 3.0 }] }, L, reg3, 5, 'MINTA').length, 0, 'a moeda do próprio golpe não conta');
  console.log('Teste da primeira fatia: ok');
}

// 30/11 (pedido da Kerah): Só manual e Recuperar
{
  const { recuperarPct, MANUAL, ALVOS_SEGURAR } = await import('./manual.mjs');
  assert.equal(recuperarPct(MANUAL), 0); assert.equal(recuperarPct(MANUAL + 75), 75); assert.equal(recuperarPct(MANUAL + 100), 100); assert.equal(recuperarPct(999), 0); assert.equal(recuperarPct(150), 0);
  assert.ok(ALVOS_SEGURAR.includes(1075) && ALVOS_SEGURAR.includes(1100) && ALVOS_SEGURAR.includes(1000));
  console.log('Teste do Só manual e Recuperar: ok');
}

// 30/11 (pedido da Kerah): nota do raio-x dos donos
{
  const { notaRaioX } = await import('./analyze.mjs');
  const dono = (pct, o = {}) => ({ pct, ativa: false, idadeH: 2000, ...o });
  const limpa = notaRaioX({ donos: [dono(2), dono(1.5), dono(1)], comum: [], insidersPct: 0.2, liqUsd: 30000, soltaUsd: 0 }, { liquidityUsd: 30000, mcapUsd: 150000 });
  assert.ok(limpa.nota >= 90, `limpa ${limpa.nota}`);
  const rsi = notaRaioX({ donos: Array.from({ length: 10 }, () => dono(2.6, { ativa: true })), comum: [{ n: 3, pct: 7 }], insidersPct: 0, liqUsd: 15000, soltaUsd: 0 }, { liquidityUsd: 15000, mcapUsd: 60000 });
  assert.ok(rsi.bundle && rsi.nota <= 40, `rsi ${rsi.nota}`);
  const vend = notaRaioX({ donos: [dono(5), dono(5)], comum: [], vendidoPct: 6, liqUsd: 1, soltaUsd: 0 }, {});
  assert.ok(vend.nota <= 70, `vendendo ${vend.nota}`);
  console.log('Teste da nota do raio-x: ok');
}

// 30/11 (caso USOF): carteiras clonadas
{
  const { summarizeRug, runChecks } = await import('./analyze.mjs');
  const rep = { topHolders: [{ address: 'P', owner: 'POOL', pct: 2.5, uiAmount: 25435223 }, { address: 'a', owner: 'A', pct: 0.27, uiAmount: 2661571 }, ...Array.from({ length: 17 }, (_, i) => ({ address: 'c' + i, owner: 'C' + i, pct: 0.051, uiAmount: 509452.12 }))], markets: [{ pubkey: 'POOL', lp: { lpLockedPct: 100 } }], totalHolders: 1559 };
  const sum = summarizeRug(rep);
  assert.equal(sum.clones, 17);
  const cfgC = JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8'));
  const ck = runChecks({ liquidityUsd: 99000, mcapUsd: 2e6, ageMin: 1600, periods: {} }, sum, cfgC).find((c) => c.id === 'holders');
  assert.ok(ck && ck.ok === false && ck.permanent && /mesmo saldo/.test(ck.detail), JSON.stringify(ck));
  console.log('Teste das carteiras clonadas: ok');
}

// 30/11 (caso ELBOCA): fatias pequenas quase iguais
{
  const { summarizeRug } = await import('./analyze.mjs');
  const pcts = [0.724, 0.715, 0.695, 0.683, 0.679, 0.678, 0.667, 0.666, 0.662, 0.634, 0.630, 0.630, 0.625, 0.623, 0.623, 0.621, 0.619, 0.619, 0.617];
  const rep = { topHolders: [{ address: 'P', owner: 'POOL', pct: 12.4, uiAmount: 1.2e8 }, ...pcts.map((p, i) => ({ address: 'a' + i, owner: 'O' + i, pct: p, uiAmount: p * 9.6e6 + i }))], markets: [{ pubkey: 'POOL', lp: { lpLockedPct: 100 } }], totalHolders: 450 };
  assert.ok(summarizeRug(rep).gemeas >= 15);
  const nat = [3.1, 2.4, 1.9, 1.6, 1.4, 1.2, 1.1, 0.95, 0.9, 0.82, 0.75, 0.7, 0.66, 0.6, 0.55, 0.52, 0.5, 0.47, 0.45];
  const rep2 = { ...rep, topHolders: [rep.topHolders[0], ...nat.map((p, i) => ({ address: 'b' + i, owner: 'Q' + i, pct: p, uiAmount: p * 9.6e6 }))] };
  assert.ok(summarizeRug(rep2).gemeas < 15, 'cauda natural: ' + summarizeRug(rep2).gemeas);
  console.log('Teste das carteiras gêmeas: ok');
}

// 04/12 (caso SUZY): grupo entrando e a simulação do grupo
{
  const { grupoEntrando } = await import('./analyze.mjs');
  const { simGrupo } = await import('./sim.mjs');
  const now = Date.now();
  const grupo = ['A', 'B', 'C', 'D', 'E', 'F'].flatMap((w, i) => [0, 1, 2, 3].map((k) => ({ kind: 'buy', from: w, usd: 54 + (k % 2) * 0.3, at: now - 120000 + i * 1500 + k * 400 })));
  const soltas = Array.from({ length: 30 }, (_, i) => ({ kind: i % 3 ? 'buy' : 'sell', from: 'x' + i, usd: 7 + i * 11, at: now - i * 20000 }));
  const g = grupoEntrando([...grupo, ...soltas], cfg.regrasEmTeste.grupoEntrando, now);
  assert.ok(g && g.carteiras === 6 && g.compras === 24, JSON.stringify(g));
  assert.equal(grupoEntrando(soltas, cfg.regrasEmTeste.grupoEntrando, now), null);
  // grupo velho (fora da janela) não conta
  assert.equal(grupoEntrando(grupo.map((x) => ({ ...x, at: x.at - 30 * 60000 })), cfg.regrasEmTeste.grupoEntrando, now), null);
  const st = {}, tk = { M: { mint: 'M', symbol: 'SUZY', priceUsd: 1, liquidityUsd: 20000, grupo: g } }, L = [];
  simGrupo({ state: st, tokens: tk, cfg, now, log: (m) => L.push(m), novos: [tk.M] });
  assert.equal(st.simGrupo.open.length, 1);
  tk.M.priceUsd = 2; simGrupo({ state: st, tokens: tk, cfg, now: now + 60000, log: (m) => L.push(m) });
  assert.equal(st.simGrupo.open.length, 0); assert.equal(st.simGrupo.closed[0].why, 'alvo'); assert.ok(st.simGrupo.stats.pnlSol > 0);
  console.log('Teste do grupo entrando: ok');
}

// 04/12: redes sociais na nota
{
  const { redesDe, scoreToken, scoreParts } = await import('./analyze.mjs');
  const r = redesDe([{ url: 'https://goonertube.fun' }, { url: 'https://x.com/goonertubefun' }, { url: 'https://discord.gg/abc' }]);
  assert.deepEqual(r.tipos, ['X', 'Discord', 'Site']); assert.ok(r.siteFun);
  assert.ok(!redesDe([{ url: 'https://fun.example.com' }]).siteFun);
  const m = { buyRatioH1: 60, volumeH1: 1000, liquidityUsd: 20000, priceChangeH1: 10 };
  const sem = scoreToken({ ...m, socials: [] }, {}), com = scoreToken({ ...m, socials: [{ url: 'https://a.fun' }, { url: 'https://x.com/a' }, { url: 'https://t.me/a' }] }, {});
  assert.equal(com - sem, 8);
  const ps = scoreParts({ ...m, socials: [{ url: 'https://x.com/a' }] }, {});
  assert.equal(ps.find((p) => p.label === 'Redes sociais').pts, 2);
  console.log('Teste das redes sociais: ok');
}

// 04/12 (caso DAMIEN): fatias quase iguais no raio-x e lista negra
{
  const { notaRaioX } = await import('./analyze.mjs');
  const { LISTAS_NEGRAS } = await import('./listas-negras.mjs');
  const dono = (pct, ui) => ({ owner: 'o' + ui, pct, ui, ativa: false, idadeH: 1000, funder: null });
  const pacote = { donos: [dono(1.02, 10.1e6), ...[8.45, 8.42, 8.4, 8.33, 8.3, 8.29, 8.22, 8.2, 8.18].map((u) => dono(u / 10, u * 1e6))], comum: [] };
  const r = notaRaioX(pacote);
  assert.ok(r.nota <= 65 && r.motivos.some((m) => /quase o mesmo saldo/.test(m.txt)), JSON.stringify(r));
  const natural = { donos: [3.1, 2.4, 1.9, 1.6, 1.4, 1.2, 1.1, 0.95, 0.9, 0.82].map((p) => dono(p, p * 1e7)), comum: [] };
  assert.ok(!notaRaioX(natural).motivos.some((m) => /quase o mesmo saldo/.test(m.txt)));
  const L = LISTAS_NEGRAS.find((x) => x.sym === 'DAMIEN');
  assert.ok(L && L.despejo.length === 105 && new Set(L.despejo).size === 105 && !L.despejo.includes(L.dev));
  const G = LISTAS_NEGRAS.find((x) => x.sym === 'G');
  assert.ok(G && G.despejo.length === 99 && new Set(G.despejo).size === 99 && !G.despejo.includes(G.dev));
  assert.equal(new Set(LISTAS_NEGRAS.map((x) => x.nome)).size, LISTAS_NEGRAS.length);
  const AI = LISTAS_NEGRAS.find((x) => x.sym === 'AI');
  assert.ok(AI && AI.despejo.length === 395 && new Set(AI.despejo).size === 395 && !AI.despejo.includes(AI.dev));
  console.log('Teste da DAMIEN (pacote e lista negra): ok');
}

// 04/12 (caso Terrainia): dinheiro que entrou e saiu
{
  const { fluxoDinheiro, saidaForte } = await import('./analyze.mjs');
  const now = Date.now();
  const tr = [...Array.from({ length: 36 }, (_, i) => ({ kind: 'buy', usd: 9, at: now - i * 7000 })), ...Array.from({ length: 22 }, (_, i) => ({ kind: 'sell', usd: 37, at: now - i * 11000 })), { kind: 'sell', usd: 999, at: now - 10 * 60000 }];
  const f = fluxoDinheiro(tr, now);
  assert.equal(f.nC, 36); assert.equal(f.nV, 22); assert.equal(f.compraUsd, 324); assert.equal(f.vendaUsd, 814); assert.ok(saidaForte(f, 20000));
  assert.ok(!saidaForte(fluxoDinheiro(tr.map((x) => ({ ...x, kind: x.kind === 'buy' ? 'sell' : 'buy' })), now), 20000));
  console.log('Teste do dinheiro saindo: ok');
}

// 04/12: perfil Radar
{
  const { PROFILE_RE, profileCfg } = await import('./autobuy.mjs');
  assert.equal(PROFILE_RE.exec('faro:perfil=radar')?.[1], 'radar');
  const r = profileCfg(cfg, 'radar');
  assert.equal(r.radar.stopPct, 25); assert.ok(r.radar.usdPorEntrada > 0); // laboratório usa US$ 1 assert.equal(r.simulacao.maxAbertas, 4);
  assert.equal(r.compra.scoreMinimo, cfg.compra.scoreMinimo); // o resto do config continua igual
  console.log('Teste do perfil Radar: ok');
}

// 04/12: simulação das 4 saídas do perfil Radar
{
  const { simRadarVariantes } = await import('./sim.mjs');
  const st = {}, now = Date.now(), tk = { M: { mint: 'M', symbol: 'P', priceUsd: 1, status: 'aprovada' } };
  const run = (px, dt) => { tk.M.priceUsd = px; simRadarVariantes({ state: st, tokens: tk, cfg, now: now + dt, log: () => {}, candidatos: dt ? [] : [tk.M], solUsd: 60 }); };
  run(1, 0); run(2.2, 60000); run(3, 120000); run(2.4, 180000); run(1.8, 240000);
  const A = st.simRadarA.closed[0], B = st.simRadarB.closed[0];
  assert.ok(A && B, 'as duas fecharam');
  assert.equal(B.why, 'queda do pico'); // 75% / -15%: saiu em 2,4 (20% abaixo de 3)
  assert.ok(B.exit === 2.4 && A.exit === 1.8, `${B.exit} ${A.exit}`); // 50% / -35%: só saiu em 1,8 (40% abaixo de 3)
  assert.ok(A.pnlPct > 0 && B.pnlPct > A.pnlPct);
  console.log('Teste das saídas do Radar na simulação: ok');
}

// 06/12 (Kerah): simulação completa (scanner/sim-vida.mjs): motor das saídas sobre as velas
{
  const { simular, SAIDAS } = await import('./sim-vida.mjs');
  const T0 = 1_800_000_000, mk = (a) => a.map(([o, h, l, c], i) => [T0 + i * 60, o, h, l, c, 1]);
  const V = mk([[1, 1, 1, 1], [1, 1.2, 0.95, 1.1], [1.1, 1.6, 1.05, 1.5], [1.5, 2, 1.4, 1.9], [1.9, 1.95, 1.2, 1.3], [1.3, 1.3, 0.5, 0.6]]);
  const t0 = T0 * 1000 + 30000;
  assert.equal(simular(V, 1, t0, SAIDAS.deg).r, 75); // topo +100%, degrau de 25 pontos
  assert.equal(simular(V, 1, t0, SAIDAS.mov20).r, 60); // stop móvel 20% do preço do topo
  assert.equal(simular(V, 1, t0, SAIDAS.a35).r, 35);
  const Q = mk([[1, 1, 1, 1], [1, 1.02, 0.8, 0.82], [0.82, 0.9, 0.5, 0.55]]);
  assert.equal(simular(Q, 1, t0, SAIDAS.deg).r, -15);
  assert.equal(simular(Q, 1, t0, SAIDAS.seg).r, -40);
  console.log('Teste da simulação completa: ok');
}

// 07/12 (Kerah): modos do Segurar, Recuperar e só manual na simulação completa
{
  const { simular, SAIDAS } = await import('./sim-vida.mjs');
  const T0 = 1_800_000_000, mk = (a) => a.map(([o, h, l, c], i) => [T0 + i * 60, o, h, l, c, 1]);
  const t0 = T0 * 1000 + 30000;
  const Q = mk([[1, 1, 1, 1], [1, 1, 0.7, 0.72], [0.72, 0.8, 0.6, 0.78], [0.78, 1.05, 0.78, 1.0]]);
  assert.equal(simular(Q, 1, t0, SAIDAS.rec75).r, -25);
  assert.equal(simular(Q, 1, t0, SAIDAS.rec100).r, 0);
  assert.equal(simular(Q, 1, t0, SAIDAS.h10).por, 'aberta');
  const L = mk(Array.from({ length: 15 }, (_, i) => [1 + i * 0.1, 1 + i * 0.1, 1 + i * 0.1, 1 + i * 0.1]));
  assert.equal(simular(L, 1, t0, SAIDAS.h10).r, 110); // 1º preço depois de 10 min
  console.log('Teste dos modos Segurar/Recuperar/manual: ok');
}

// 18/12 (Kerah, caso Donut): relatório OCO do RugCheck (moeda nova que ele ainda não indexou): creator nulo, sem pools,
// sem donos, totalHolders 0. Não é seguro nem perigo: não aprova, não reprova de vez, não vira referência nem alarme
{
  const { analyze, summarizeRug, rugVazio, runChecks, rugAlerts, primeiraFatia, insiderAlerts, scoreParts, baselineFrom } = await import('./analyze.mjs');
  const { preBuyBlock } = await import('./autobuy.mjs');
  const oco = { mintAuthority: null, freezeAuthority: null, creator: null, creatorBalance: 0, markets: [], topHolders: [], totalHolders: 0,
    risks: [{ name: 'Low Liquidity', level: 'danger', value: '$0' }], score_normalised: null, token: { mintAuthority: null, freezeAuthority: null } };
  const mk = { symbol: 'DONUT', liquidityUsd: 13500, mcapUsd: 52000, volumeH1: 90000, buyRatioH1: 60, priceChangeH1: 30, ageMin: 40, naCurva: false };
  assert.equal(rugVazio(oco), true);
  assert.equal(rugVazio(report()), false);
  assert.equal(rugVazio({ ...oco, _proprio: true }), false);
  const sum = summarizeRug(oco);
  assert.equal(sum.vazio, true);
  assert.equal(sum.top10Pct, null, 'top 10 sem donos é desconhecido, não 0%');
  assert.equal(sum.totalHolders, null, 'o 0 do relatório oco é falta de dado');
  // não aprova nem reprova de vez (o "Low Liquidity" dele é falta do dado da pool)
  const res = analyze(mk, oco, cfg);
  assert.equal(res.status, 'aguardando');
  assert.equal(res.permanent, false);
  assert.ok(/relatório vazio/.test(res.reasons[0]));
  const ck = Object.fromEntries(res.checks.map((c) => [c.id, c]));
  assert.equal(ck.holders.ok, null, 'holders sem dado não é ✓');
  assert.equal(ck.rugcheck.ok, null, 'RugCheck sem dado não é ✓ nem ✕');
  assert.equal(ck.dev.ok, null);
  assert.equal(ck.lp.ok, false);
  // a nota não ganha a distribuição cheia sem dado
  assert.equal(scoreParts(mk, sum).find((p) => p.label === 'Distribuição').pts, 8);
  // mint/freeze AUSENTES no relatório = sem dado; null presente = revogado
  const semCampo = runChecks(mk, summarizeRug({ ...report(), mintAuthority: undefined, freezeAuthority: undefined }), cfg);
  assert.equal(semCampo.find((c) => c.id === 'mint').ok, null);
  assert.equal(runChecks(mk, summarizeRug(report()), cfg).find((c) => c.id === 'mint').ok, true);
  // lista de donos vazia não é "lista negra vendendo" nem "insider vendendo"
  const reg = {}; const lista = { own0: { moedas: [] } };
  primeiraFatia(summarizeRug(report()), lista, reg, 5, 'X');
  assert.deepEqual(primeiraFatia(sum, lista, reg, 5, 'X'), []);
  const ir = {}; insiderAlerts(ir, summarizeRug(report({ holders: holders([5, 3, 2], { 0: { insider: true } }) })), cfg);
  assert.equal(insiderAlerts(ir, sum, cfg).eventos.length, 0);
  // concentração com referência sem top 10 não quebra nem alarma
  assert.ok(!rugAlerts(baselineFrom(sum), summarizeRug(report({ holders: holders([40, 10, 5]) })), cfg).some((a) => a.id === 'concentracao'));
  // compra automática não passa com relatório oco
  assert.ok(/relatório vazio/.test(preBuyBlock(oco, cfg) || ''));
  assert.equal(preBuyBlock(report(), cfg), null);
  console.log('Teste do relatório vazio do RugCheck: ok');
}

// 18/12 (pedido da Kerah): com o RugCheck sem dados da moeda, a segurança vem da checagem própria (blockchain + Jupiter),
// com a origem de cada dado, e só nesse caso (relatório com dados continua valendo como sempre)
{
  const { lerCurva, lerPool, lpQueimadaPct, b58 } = await import('./api.mjs');
  const { summarizeRug, runChecks } = await import('./analyze.mjs');
  // base58: chave toda zero = 32 "1"; System Program
  assert.equal(b58(new Uint8Array(32)), '1'.repeat(32));
  assert.equal(b58(Uint8Array.from([0, 0, 1])), '112');
  // conta da curva: 8 + 5 u64 + bool + creator
  const curva = Buffer.alloc(81); curva.writeBigUInt64LE(85_000_000_000n, 32); curva[48] = 0; curva.fill(7, 49, 81);
  const lc = lerCurva(curva);
  assert.equal(lc.solReal, 85); assert.equal(lc.completa, false); assert.equal(lc.criador, b58(Buffer.alloc(32, 7)));
  // conta da pool da PumpSwap (packed): base_mint em 43, lp_mint em 107, lp_supply em 203, coin_creator em 211
  const pool = Buffer.alloc(245); pool.fill(1, 43, 75); pool.fill(3, 107, 139); pool.writeBigUInt64LE(4_190_000_000_000n, 203); pool.fill(9, 211, 243);
  const lp = lerPool(pool);
  assert.equal(lp.baseMint, b58(Buffer.alloc(32, 1))); assert.equal(lp.lpMint, b58(Buffer.alloc(32, 3))); assert.equal(lp.lpSupply, 4_190_000_000_000); assert.equal(lp.criador, b58(Buffer.alloc(32, 9)));
  assert.equal(lpQueimadaPct(4_190_000_000_000, 0), 100);
  assert.equal(Math.round(lpQueimadaPct(1000, 400)), 60);
  assert.equal(lpQueimadaPct(0, 0), null, 'sem lp_supply não dá para confirmar');
  // relatório da checagem própria: fatia do dev lida direto e origem em cada checagem
  const own = { _proprio: true, _motivo: 'RugCheck sem dados da moeda', _fontes: { mint: 'Blockchain', holders: 'Blockchain', creator: 'Blockchain', devPct: 'Jupiter', totalHolders: 'Jupiter', lp: 'Blockchain' },
    _devPct: 1.2, _curva: null, mintAuthority: null, freezeAuthority: null, topHolders: holders([4, 3, 2.5, 2, 1.5]), markets: [{ pubkey: 'POOL' }],
    knownAccounts: {}, creator: 'DEVX', lpLockedPct: 100, transferFee: { pct: 0 }, totalHolders: 640, score_normalised: null, risks: [] };
  const so = summarizeRug(own);
  assert.equal(so.devPct, 1.2, 'fatia do dev da Jupiter, não do top 20');
  const ck = Object.fromEntries(runChecks({ liquidityUsd: 13500, mcapUsd: 52000, naCurva: false }, so, cfg).map((c) => [c.id, c]));
  assert.equal(ck.lp.ok, true); assert.equal(ck.lp.fonte, 'Blockchain');
  assert.equal(ck.dev.fonte, 'Blockchain + Jupiter');
  assert.equal(ck.holders.fonte, 'Blockchain + Jupiter');
  assert.ok(/dev segura 1\.2%/i.test(ck.dev.detail));
  // na curva: SOL da curva no detalhe
  const naCurva = runChecks({ liquidityUsd: 0, mcapUsd: 30000, naCurva: true }, summarizeRug({ ...own, _curva: { solReal: 42.5, completa: false } }), cfg).find((c) => c.id === 'lp');
  assert.ok(/42,5 SOL na curva/.test(naCurva.detail)); assert.equal(naCurva.fonte, 'Blockchain');
  // relatório do RugCheck com dados: sem marca de origem
  assert.ok(runChecks({ liquidityUsd: 60000, mcapUsd: 400000 }, summarizeRug(report()), cfg).every((c) => !c.fonte));

  // rodada: RugCheck vazio -> checagem própria; RugCheck com dados -> ele mesmo (a própria nem é chamada)
  const MV = 'VAZIO', MC = 'CHEIO';
  const mk2 = { [MV]: [pair(MV, 'DONUT', {})], [MC]: [pair(MC, 'CHEIA', {})] };
  let ownChamadas = [];
  const apiV = { ...api, getSolanaCandidates: async () => [MV, MC].map((mint) => ({ mint, source: 'perfis novos', links: [] })),
    getMarketData: async (mints) => new Map(mints.filter((m) => mk2[m]).map((m) => [m, mk2[m]])),
    getRugReport: async (mint) => (mint === MV ? { creator: null, markets: [], topHolders: [], totalHolders: 0, risks: [{ name: 'Low Liquidity', level: 'danger' }] } : report()),
    getOwnRugReport: async (mint) => { ownChamadas.push(mint); return { ...own }; } };
  const stV = await runOnce({ api: apiV, cfg: { ...cfg, carteira: { ...cfg.carteira, enderecoPublico: '' } }, state: {}, now });
  assert.deepEqual(ownChamadas, [MV], 'a checagem própria só roda para a moeda com o RugCheck vazio');
  const tv = stV.tokens[MV];
  assert.ok(tv.rugProprio, 'aprovação pela checagem própria fica marcada (a compra automática não usa)');
  assert.equal(tv.rugFonte?.motivo, 'RugCheck sem dados da moeda');
  assert.ok((tv.checks || []).some((c) => c.fonte === 'Blockchain'), JSON.stringify(tv.checks));
  assert.ok(/RugCheck sem dados da moeda/.test(tv.checks.find((c) => c.id === 'rugcheck').label));
  assert.ok(!stV.tokens[MC].rugFonte && (stV.tokens[MC].checks || []).every((c) => !c.fonte));
  console.log('Teste da checagem própria com o RugCheck vazio: ok');
}

// 19/12 (pedido da Kerah): LISTA NEGRA DE DEVS (scanner/bloqueio.mjs)
{
  const { mkdtemp, writeFile: wf, readFile: rf } = await import('node:fs/promises');
  const os = await import('node:os');
  const { default: path } = await import('node:path');
  const BL = await import('./bloqueio.mjs');
  // a lista do repositório: 103 creators válidos, sem repetidos, e a carteira AU3L nos donos bloqueados
  const lista = JSON.parse(await rf(new URL('../listas/devs-bloqueados.json', import.meta.url), 'utf8'));
  assert.ok(lista.creators.length >= 103);
  assert.equal(new Set(lista.creators).size, lista.creators.length);
  assert.ok(lista.creators.every((c) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(c)));
  assert.deepEqual(lista.donosBloqueados, ['AU3LtbmfAChrDbshZoCCpTcvSk6vMdAenmHfazASa8bL']);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'faro-bl-'));
  const DEV = 'DevRuim111111111111111111111111111111111111', DONO = 'DonoRuim11111111111111111111111111111111111', ENV = 'Envuvido11111111111111111111111111111111111';
  const ant = { arq: process.env.FARO_BLOQUEIO_ARQ, dir: process.env.FARO_PUSH_DIR };
  process.env.FARO_BLOQUEIO_ARQ = path.join(dir, 'lista.json'); process.env.FARO_PUSH_DIR = dir;
  await wf(process.env.FARO_BLOQUEIO_ARQ, JSON.stringify({ creators: [DEV], donosBloqueados: [DONO], moedasParaBanir: ['MintMarcado1111111111111111111111111111111'] }));
  await wf(path.join(dir, 'devs-bloqueados-auto.json'), JSON.stringify({ creators: {}, envolvidos: { [ENV]: { mint: 'X', sym: 'X' } } }));
  const L = await BL.lerBloqueio({ forcar: true });
  assert.ok(BL.motivoBloqueio({ creator: DEV }, L));
  assert.equal(BL.motivoBloqueio({ creator: 'own1' }, L), null);
  assert.ok(BL.motivoBloqueio({ mint: 'M1', donosMints: new Map([['M1', DONO]]) }, L));
  assert.ok(BL.motivoBloqueio({ holders: [{ owner: DONO, pct: 0.01 }] }, L), 'qualquer saldo da carteira bloqueada bloqueia');
  assert.equal(BL.motivoBloqueio({ holders: [{ owner: ENV, pct: 0.5 }] }, L), null, 'envolvido com menos de 1% não bloqueia');
  assert.match(BL.motivoBloqueio({ holders: [{ owner: ENV, pct: 2 }] }, L), /^Envolvido/, '02/01 06:50: envolvido volta a esconder'); assert.match(BL.envolvidoEntre([{ owner: ENV, pct: 2 }], L), /^Envolvido em moeda/); assert.equal(BL.envolvidoEntre([{ owner: ENV, pct: 0.5 }], L), null); assert.match(BL.motivoBloqueio({ holders: [{ owner: ENV, pct: 2 }], compra: true }, L), /^Envolvido/, 'para comprar, ainda barra');
  assert.ok(BL.motivoBloqueio({ creator: ENV }, L), 'envolvido que cria moeda também é bloqueado');
  assert.ok(BL.motivoBloqueio({ mint: 'MintMarcado1111111111111111111111111111111' }, L), 'moeda que ela mandou banir some');
  assert.ok(BL.motivoBloqueio({ devLanc: { sol: 3, pct: 9.5 } }, L), 'dev comprou grande some');
  assert.equal(BL.motivoBloqueio({ devLanc: { sol: 0.5, pct: 1.6 } }, L), null, 'dev comprou ok segue');
  assert.ok(BL.motivoBloqueio({ devLanc: { sol: 20, pct: null } }, L));
  assert.deepEqual(await BL.moedasParaBanir(), ['MintMarcado1111111111111111111111111111111']);
  { const MM = 'MintMarcado1111111111111111111111111111111', AQ = path.join(dir, 'devs-bloqueados-auto.json'), velho = await readFile(AQ, 'utf8');
    await wf(AQ, JSON.stringify({ creators: { [DEV]: { mint: MM, papel: 'dev' } }, envolvidos: {}, mints: { [MM]: { tentEnv: 2 } } }));
    assert.deepEqual(await BL.moedasParaBanir(), [MM], 'DECK: só o dev banido, sem envolvidos: tenta de novo');
    await wf(AQ, JSON.stringify({ creators: { [DEV]: { mint: MM, papel: 'dev' } }, envolvidos: {}, mints: { [MM]: { tentEnv: 5 } } }));
    assert.deepEqual(await BL.moedasParaBanir(), [], 'depois de 5 tentativas desiste');
    await wf(AQ, velho); await BL.lerBloqueio({ forcar: true }); }

  // moeda que nasceu e morreu: caiu 80%+ do topo e ficou 15 min sem negócios
  const n0 = Date.UTC(2026, 11, 19, 12, 0, 0);
  let r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 5 * min });
  let v = BL.vigiarMorte(r, { preco: 0.15, negocios5m: 0, nascida: n0, agora: n0 + 11 * min });
  assert.ok(!v.morta, 'acabou de parar: ainda não');
  v = BL.vigiarMorte(r, { preco: 0.15, negocios5m: 0, nascida: n0, agora: n0 + 21 * min });
  assert.ok(v.morta && v.banir, 'vrau antes de 1 h: some e bane');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 30 * min });
  BL.vigiarMorte(r, { preco: 0.15, negocios5m: 0, nascida: n0, agora: n0 + 90 * min });
  v = BL.vigiarMorte(r, { preco: 0.15, negocios5m: 0, nascida: n0, agora: n0 + 101 * min });
  assert.ok(v.morta && !v.banir, 'morreu depois de 1 h: some, sem ban');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 });
  BL.vigiarMorte(r, { preco: 0.15, negocios5m: 0, nascida: n0, agora: n0 + 6 * min });
  BL.vigiarMorte(r, { preco: 0.15, negocios5m: 4, nascida: n0, agora: n0 + 12 * min });
  v = BL.vigiarMorte(r, { preco: 0.15, negocios5m: 0, nascida: n0, agora: n0 + 16 * min });
  assert.ok(!v.morta, 'voltou a ter negócio: conta de novo');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 });
  v = BL.vigiarMorte(r, { preco: 0.3, negocios5m: 30, nascida: n0, agora: n0 + 40 * min });
  assert.ok(!v.morta, 'caiu 70% agora: espera recuperar');
  v = BL.vigiarMorte(r, { preco: 0.3, negocios5m: 30, nascida: n0, agora: n0 + 60 * min });
  assert.ok(v.morta && v.banir, 'caiu 70% e não recuperou até 1 h de vida: tchau e ban');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 2 * min });
  BL.vigiarMorte(r, { preco: 0.35, negocios5m: 300, nascida: n0, agora: n0 + 10 * min });
  BL.vigiarMorte(r, { preco: 0.7, negocios5m: 300, nascida: n0, agora: n0 + 14 * min });
  v = BL.vigiarMorte(r, { preco: 0.55, negocios5m: 300, nascida: n0, agora: n0 + 60 * min });
  assert.ok(!v.morta, 'caiu 65%, recuperou rápido e não caiu mais: fica');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 2 * min });
  BL.vigiarMorte(r, { preco: 0.35, negocios5m: 300, nascida: n0, agora: n0 + 10 * min });
  BL.vigiarMorte(r, { preco: 0.5, negocios5m: 300, nascida: n0, agora: n0 + 25 * min });
  v = BL.vigiarMorte(r, { preco: 0.3, negocios5m: 300, nascida: n0, agora: n0 + 41 * min });
  assert.ok(v.morta && v.banir, 'caiu 65%, não recuperou e 30 min depois segue caída: tchau e ban');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 80 * min });
  v = BL.vigiarMorte(r, { preco: 0.3, negocios5m: 300, nascida: n0, agora: n0 + 150 * min });
  assert.ok(!v.morta, 'caiu 70% depois da primeira hora: não é a regra dos 60%');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 3 * min });
  v = BL.vigiarMorte(r, { preco: 0.08, negocios5m: 250, nascida: n0, agora: n0 + 8 * min });
  assert.ok(v.morta && v.banir, 'caiu 90%+ antes de 1 h: sai e bane na hora, mesmo com snipers negociando');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 90 * min });
  v = BL.vigiarMorte(r, { preco: 0.05, negocios5m: 40, nascida: n0, agora: n0 + 120 * min });
  assert.ok(v.morta && !v.banir, 'caiu 90%+ depois de 1 h: sai, sem ban');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 2 * min });
  v = BL.vigiarMorte(r, { preco: 0.35, negocios5m: 400, nascida: n0, agora: n0 + 3 * min });
  assert.ok(!v.morta, 'caiu 65% de uma vez: ainda não');
  v = BL.vigiarMorte(r, { preco: 0.17, negocios5m: 400, nascida: n0, agora: n0 + 6 * min });
  assert.ok(v.morta && v.banir, 'despencou 80%+ em menos de 5 min desde o topo, com negócios seguindo: sai e bane na hora');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 2 * min });
  v = BL.vigiarMorte(r, { preco: 0.17, negocios5m: 400, nascida: n0, agora: n0 + 20 * min });
  assert.ok(!v.morta, 'caiu 83% devagar (18 min) e segue negociando: não é despencada');
  r = {}; BL.vigiarMorte(r, { preco: 1, negocios5m: 300, nascida: n0, agora: n0 + 80 * min });
  v = BL.vigiarMorte(r, { preco: 0.17, negocios5m: 400, nascida: n0, agora: n0 + 83 * min });
  assert.ok(v.morta && v.banir, 'despencou (80% de uma vez) depois de 1 h: ban também');
  { const rf = {}; const vv = (p, b, at) => { BL.vigiarMorte(rf, { preco: p, negocios5m: 100, nascida: n0, agora: n0 + at * min }); return BL.fiboMorta(rf, { preco: p, compras5m: b, agora: n0 + at * min }); };
    vv(1.3, 50, 1); vv(5.3, 50, 4); vv(3.5, 20, 6);
    assert.ok(!vv(1.8, 0, 10), 'abaixo da fibo sem compras: espera confirmar');
    assert.ok(vv(1.76, 0, 15), 'Pumpfun Deck: abaixo da fibo 61,8% e compras zeradas por 5 min = morta');
    const rg = {}; BL.vigiarMorte(rg, { preco: 1.3, negocios5m: 100, nascida: n0, agora: n0 }); BL.vigiarMorte(rg, { preco: 5.3, negocios5m: 100, nascida: n0, agora: n0 + min });
    BL.fiboMorta(rg, { preco: 1.8, compras5m: 0, agora: n0 + 2 * min });
    assert.ok(!BL.fiboMorta(rg, { preco: 1.8, compras5m: 3, agora: n0 + 8 * min }), 'voltou a ter compra: não'); }
  // moeda que o Faro não viu nascer: primeira hora conferida nas velas de 1 min
  const vl = (pxs) => pxs.map((p, i) => [n0 + i * min, p, p, p, p]);
  assert.ok(BL.avaliarLancamento(vl([1, 2, 3, 1.2, 0.5, 0.4])).morta, 'SEYONG: caiu 87% em 3 min do topo = nasceu e morreu');
  assert.ok(!BL.avaliarLancamento(vl([1, 2, 3, 2.5, 2, 1.6, 1.2, 1, 0.9, 0.8])).morta, 'caiu 73% devagar: não');
  assert.ok(!BL.avaliarLancamento(vl([1, 2, 3, 2, 1.5, 1.2, 1, 0.9, 0.7, 0.55])).morta, 'caiu 82% em 9 min (sem os 90%): não');
  assert.ok(BL.avaliarLancamento(vl([1, 3, 2, 1.5, 1.2, 1, 0.8, 0.6, 0.4, 0.25])).morta, 'caiu 92% na primeira hora: sim');
  assert.ok(BL.velaVermelha([n0, 1, 1, 0.5, 0.6]) && !BL.velaVermelha([n0, 1, 1.2, 0.9, 1.1]), 'primeira vela vermelha');
  assert.ok(BL.avaliarLancamento([[n0, 1, 1, 0.08, 0.09], [n0 + min, 0.09, 0.1, 0.08, 0.09]], BL.MORTA, n0).morta, '69YrJG: já nasceu com vela vermelha de -90%');
  { // 19/12 01:58: lista negra antiga (lista-negra.json) também bloqueia
    const fsp = await import('node:fs/promises'), os = await import('node:os');
    const antD = process.env.FARO_PUSH_DIR; const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'ln-')); process.env.FARO_PUSH_DIR = d;
    const DEVV = '7JXZxeQ2TUjJyZw1mdME2GYNeWvyUE6SmiSw39NJMxZs';
    await fsp.writeFile(path.join(d, 'lista-negra.json'), JSON.stringify({ carteiras: { [DEVV]: { papel: 'dev', moedas: [{ mint: 'X', sym: 'CRAZYMIS' }] } } }));
    const L = await BL.lerBloqueio({ forcar: true });
    assert.match(BL.motivoBloqueio({ mint: 'NOVA', creator: DEVV }, L) || '', /lista negra.*golpe anterior \(CRAZYMIS\)/, 'dev da lista antiga: some');
    if (antD) process.env.FARO_PUSH_DIR = antD; else delete process.env.FARO_PUSH_DIR; await BL.lerBloqueio({ forcar: true }); }
  { // 19/12 01:39: dev com histórico (Recém-lançadas, Carteiras e Radar)
    const f = { devMaxTokensAnteriores: 5 };
    assert.match(BL.devHistoricoRuim({ dangerRisks: [{ name: 'Creator history of rugged tokens' }] }, f), /Creator history/);
    assert.match(BL.devHistoricoRuim({ rugged: true }, f), /rugada/);
    assert.match(BL.devHistoricoRuim({ devPreviousTokens: 9, devPrevMaxMc: 900000 }, f), /série/);
    assert.match(BL.devHistoricoRuim({ devPreviousTokens: 2, devPrevMaxMc: 8000 }, f), /morreram/);
    assert.equal(BL.devHistoricoRuim({ devPreviousTokens: 2, devPrevMaxMc: 80000 }, f), null, 'dev com moeda anterior que deu certo: limpo');
    assert.equal(BL.devHistoricoRuim({ devPreviousTokens: 0, devPrevMaxMc: null }, f), null, 'primeira moeda do dev: limpo');
    assert.equal(BL.devHistoricoRuim({ vazio: true, rugged: true }, f), null, 'relatório vazio: não julga'); }
  { // 19/12 01:30: GeckoTerminal em pausa/429 = sem resposta (null, nada guardado); resposta vazia = sem velas, guardada
    const antD = process.env.FARO_PUSH_DIR; process.env.FARO_PUSH_DIR = await (await import('node:fs/promises')).mkdtemp(path.join((await import('node:os')).tmpdir(), 'lanc-'));
    BL._zerarLancamentos(); const ag = n0 + 300 * min;
    let r0 = await BL.nasceuMortaHist('GTPAUSA', { pair: 'P', criada: n0, agora: ag, buscar: async () => { throw new Error('429'); } });
    assert.equal(r0, null, 'GeckoTerminal sem resposta: null, não "sem velas"');
    r0 = await BL.nasceuMortaHist('GTPAUSA', { pair: 'P', criada: n0, agora: ag, buscar: async () => ({ data: { attributes: { ohlcv_list: [] } } }) });
    assert.ok(r0 && r0.semDados && !r0.cache, 'depois que a GeckoTerminal responde, vazio = sem velas');
    r0 = await BL.nasceuMortaHist('GTPAUSA', { pair: 'P', criada: n0, agora: ag + min, buscar: async () => { throw new Error('não devia consultar'); } });
    assert.ok(r0.cache && r0.semDados, 'sem velas fica guardado e marcado como cache (não gasta vaga na rodada)');
    const vel = (j, lst) => ({ data: { attributes: { ohlcv_list: lst } } });
    // Mario 64 SNES: 8 h de vida, topo 5 e hoje 0,9 (-82%) devagar = em queda, sem ban
    { const ag3 = n0 + 8 * 60 * min, s3 = Math.floor(ag3 / 1000), nas = Math.floor(n0 / 1000);
      const lst = [[nas, 1, 1, 1, 1], [nas + 60, 1, 1.2, 1, 1.1], [nas + 4 * 3600, 3, 5, 3, 4], [nas + 6 * 3600, 2, 2, 1.5, 1.5], [s3 - 60, 0.9, 0.9, 0.9, 0.9]];
      const r3 = await BL.nasceuMortaHist('MARIO', { pair: 'P', criada: n0, agora: ag3, buscar: async () => vel(0, lst) });
      assert.ok(r3.morta && r3.banir === false, 'moeda de 8 h 80%+ abaixo do topo: some sem ban'); }
    // Goofy: 72 dias, topo 0,000043 e hoje 0,0000021 (-95%) devagar = morta, sem ban
    const ag2 = n0 + 72 * 24 * 60 * min, s0 = Math.floor(ag2 / 1000);
    const bus = async (u) => (/\/day\?/.test(u) ? vel(0, [[s0 - 86400 * 60, 1, 43, 1, 30], [s0 - 86400, 3, 3, 2, 2.1]]) : vel(0, Array.from({ length: 10 }, (_, i) => [s0 - 600 + i * 60, 2.2, 2.2, 2.1, 2.1])));
    r0 = await BL.nasceuMortaHist('GOOFY', { pair: 'P', criada: n0, agora: ag2, buscar: bus });
    assert.ok(r0.morta && r0.banir === false && r0.quedaPct >= 90, 'moeda velha 95% abaixo do topo: some sem ban');
    BL._zerarLancamentos(); if (antD) process.env.FARO_PUSH_DIR = antD; else delete process.env.FARO_PUSH_DIR; }
  { const vv = [[n0, 1, 1, 1, 1], [n0 + 5 * min, 3, 3, 3, 3], [n0 + 20 * min, 1, 1, 1, 1], [n0 + 28 * min, 0.9, 0.9, 0.9, 0.9]];
    const a = BL.avaliarLancamento(vv, BL.MORTA, n0); assert.ok(a.morta && a.banir, 'caiu 70% no lançamento e não recuperou (sem negócio depois): tchau e ban'); }

  // rodada: dev bloqueado some, sem creator fica de fora até descobrir, colada por ela aparece como Bloqueada
  const mk = { BADDEV: [pair('BADDEV', 'RUIM', {})], SEMDEV: [pair('SEMDEV', 'NADA', {})], ACOMPB: [pair('ACOMPB', 'COLADA', {})], LIMPA: [pair('LIMPA', 'LIMPA', {})] };
  const criadores = { BADDEV: DEV, ACOMPB: DEV, LIMPA: 'own1', SEMDEV: null };
  const apiB = { ...api, getSolanaCandidates: async () => ['BADDEV', 'SEMDEV', 'LIMPA'].map((mint) => ({ mint, source: 'perfis novos', icon: null, description: '', links: [] })),
    getMarketData: async (mints) => new Map(mints.filter((m) => mk[m]).map((m) => [m, mk[m]])), getRugReport: async () => report(), criadorDe: async (m) => criadores[m] ?? null, nasceuMortaHist: async () => ({ morta: false }), primeiraVermelha: async () => false,
    lerAcomp: async () => ({ mints: ['ACOMPB'] }), getWalletOps: async (o, s) => ({ ops: [], lastSig: s || 'x' }) };
  let stB = await runOnce({ api: apiB, cfg, state: {}, now });
  assert.ok(!stB.tokens.BADDEV, 'dev bloqueado não entra');
  assert.ok(!stB.tokens.SEMDEV && stB.esperaCreator.SEMDEV, 'sem creator fica esperando, fora do painel');
  assert.ok(stB.tokens.LIMPA, 'moeda limpa segue');
  assert.equal(stB.tokens.ACOMPB?.status, 'reprovada');
  assert.ok(/^Bloqueada:/.test(stB.tokens.ACOMPB.reasons[0]) && stB.tokens.ACOMPB.bloqueado);
  criadores.SEMDEV = DEV;
  stB = await runOnce({ api: apiB, cfg, state: stB, now: now + 2 * min });
  assert.ok(!stB.tokens.SEMDEV && !stB.esperaCreator.SEMDEV, 'creator descoberto e bloqueado: sai de vez');
  const log = JSON.parse(await rf(path.join(dir, 'devs-bloqueados-log.json'), 'utf8')).moedas;
  for (const m of ['BADDEV', 'SEMDEV', 'ACOMPB']) assert.ok(log.some((x) => x.mint === m && x.creator === DEV && x.funil && x.motivo), `log de ${m}`);
  process.env.FARO_BLOQUEIO_ARQ = ant.arq || ''; if (!ant.arq) delete process.env.FARO_BLOQUEIO_ARQ;
  if (ant.dir) process.env.FARO_PUSH_DIR = ant.dir; else delete process.env.FARO_PUSH_DIR;
  await BL.lerBloqueio({ forcar: true });
  console.log('Teste da lista negra de devs: ok');
}

// ===== 22/12: revisão geral (leitura das carteiras, reserva do RPC, bans ao mesmo tempo, prova, dev) =====
{
  const { mkdtemp, readFile: rf, writeFile: wf } = await import('node:fs/promises');
  const { spawnSync } = await import('node:child_process');
  const os = await import('node:os'), path = await import('node:path');
  const A = await import('./api.mjs'), BL = await import('./bloqueio.mjs');
  const fetchAntes = globalThis.fetch;
  const resp = (j, status = 200) => ({ ok: status === 200, status, json: async () => j });
  const agoraS = Math.floor(Date.now() / 1000);

  // 1. O servidor não tem mais a transação do marcador: recomeça pelas novas, sem repetir as que já viu
  const chamar = async (m, [, o]) => { if (o.until) throw new Error('Transaction ABC not found'); return [{ signature: 'n2', blockTime: 200 }, { signature: 'n1', blockTime: 150 }, { signature: 'velha', blockTime: 50 }]; };
  let r = await A.assinaturasNovas(chamar, 'W', 'ABC', { desde: 100000 });
  assert.deepEqual([r.refeito, r.topo.signature, r.sigs.map((s) => s.signature)], [true, 'n2', ['n2', 'n1']]);
  r = await A.assinaturasNovas(chamar, 'W', 'n1', { desde: 0 });
  assert.deepEqual(r.sigs.map((s) => s.signature), ['n2'], 'marcador que ainda aparece na lista corta nele');
  await assert.rejects(A.assinaturasNovas(async () => { throw new Error('RPC pediu pausa (429)'); }, 'W', 'ABC'), /429/, 'outro erro não recomeça');

  // 2. RPC: cada tentativa vai para um endereço diferente; transação recente ainda vazia não é pulada
  const usados = [];
  globalThis.fetch = async (url, o) => {
    const { method } = JSON.parse(o.body); usados.push(url);
    if (method === 'getBalance') { if (new Set(usados).size < 3) throw new Error('fora do ar'); return resp({ result: { value: 5e9 } }); }
    if (method === 'getSignaturesForAddress') return resp({ result: [{ signature: 's2', blockTime: agoraS }, { signature: 's1', blockTime: agoraS - 5 }] });
    return resp({ result: JSON.parse(o.body).params[0] === 's1' ? { blockTime: agoraS, meta: { err: null }, transaction: { message: { accountKeys: [] } } } : null });
  };
  const rpcAntes = process.env.SOLANA_RPC_URL; process.env.SOLANA_RPC_URL = 'https://robo.teste/';
  assert.equal(await A.getSolBalance('W'), 5); assert.equal(new Set(usados).size, 3); assert.equal(usados.length, 3, 'não repete o endereço que falhou');
  assert.equal((await A.getWalletOps('W', 's0')).lastSig, 's1', 'para antes da transação que ainda não chegou');
  if (rpcAntes === undefined) delete process.env.SOLANA_RPC_URL; else process.env.SOLANA_RPC_URL = rpcAntes;
  globalThis.fetch = fetchAntes;

  // 3. Dois bans ao mesmo tempo: nenhum apaga o outro
  const dir = await mkdtemp(path.join(os.tmpdir(), 'faro-rev-')), dirAntes = process.env.FARO_PUSH_DIR;
  process.env.FARO_PUSH_DIR = dir;
  const D1 = 'DevUm11111111111111111111111111111111111111', D2 = 'DevDois111111111111111111111111111111111111';
  await Promise.all([['MintUm', D1], ['MintDois', D2]].map(([mint, creator]) => BL.banirMorta({ mint, creator, funil: 'teste', soDev: true, log: () => {} })));
  assert.deepEqual(Object.keys(JSON.parse(await rf(path.join(dir, 'devs-bloqueados-auto.json'), 'utf8')).creators).sort(), [D1, D2].sort());
  if (dirAntes) process.env.FARO_PUSH_DIR = dirAntes; else delete process.env.FARO_PUSH_DIR;
  await BL.lerBloqueio({ forcar: true });

  // 4. Dev pela blockchain: sem alcançar a criação, não inventa o dev; usa o criador já conhecido
  const { analisarDev } = await import('./dev-rede.mjs');
  const cheia = Array.from({ length: 1000 }, (_, i) => ({ signature: `x${i}`, blockTime: agoraS }));
  const rpcCheio = async (m, p) => (m === 'getTokenSupply' ? { value: { uiAmount: 1000 } } : m === 'getSignaturesForAddress' ? (p[0] === 'MOEDA' ? cheia : []) : m === 'getTokenAccountsByOwner' ? { value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: p[0] === 'DEVBOM' ? 70 : 0 } } } } } }] } : { transaction: { message: { accountKeys: [{ pubkey: 'COMPRADOR', signer: true }] } }, meta: {} });
  assert.equal((await analisarDev('MOEDA', rpcCheio)).dev, null);
  const dv = await analisarDev('MOEDA', rpcCheio, {}, 'DEVBOM'); assert.equal(dv.dev, 'DEVBOM'); assert.equal(dv.agoraPct, 7);

  // 5. Trabalhador de análise passa só o config: dev em série continua marcado
  const { olharDev } = await import('./forca.mjs');
  globalThis.fetch = async (url) => (/rugcheck/.test(String(url)) ? resp({ creator: D1, topHolders: [], markets: [], creatorTokens: Array.from({ length: 9 }, () => ({ marketCap: 1000 })) }) : resp({}, 404));
  assert.ok((await olharDev('MintSerie', { devRede: { ligado: false }, devTransferencia: false }, null)).alto.some((x) => /dev em série/.test(x)));

  // 6. Prova: comprou e vendeu na mesma volta não abre cópia simulada
  const { rodadaProva, resumoProva } = await import('./prova.mjs');
  globalThis.fetch = async (url) => resp(/dexscreener/.test(String(url)) ? ['MA', 'MB'].map((m) => ({ baseToken: { address: m, symbol: m }, priceUsd: '1', liquidity: { usd: 9000 } })) : {});
  const nv = (mint) => ({ mint, carteira: 'CP', apelido: '🧪 CP', at: Date.now() - 5000 });
  await rodadaProva({ novas: [nv('MA'), nv('MB')], vendas: [{ mint: 'MA', carteira: 'CP', at: Date.now() }], cfg: {}, log: () => {} });
  assert.equal((await resumoProva()).abertas, 1);
  globalThis.fetch = fetchAntes;

  // 7. Laço ao vivo de verdade (rede de mentira): carteira ⭐ é rápida, o RPC reserva é usado e a carteira presa volta a ler
  const dv7 = await mkdtemp(path.join(os.tmpdir(), 'faro-vivo-')), W = 'Estre1a1111111111111111111111111111111111111';
  await wf(path.join(dv7, 'carteiras-seguidas.json'), JSON.stringify({ carteiras: [{ endereco: W, apelido: '⭐ Teste' }] }));
  await wf(path.join(dv7, 'ao-vivo.json'), JSON.stringify({ lastSig: { [W]: 'sumiu' }, compras: [] }));
  await wf(path.join(dv7, 'rede.mjs'), `const M='MoedaTeste111111111111111111111111111111111',W='${W}',t=Math.floor(Date.now()/1000)-20;
globalThis.fetch=async(url,o)=>{const ok=(j)=>({ok:true,status:200,json:async()=>j});if(/publicnode/.test(url))throw new Error('fora do ar');if(!/robo\\.teste/.test(url))return {ok:false,status:404,json:async()=>({})};
const {method,params}=JSON.parse(o.body);if(method==='getSignaturesForAddress')return params[1].until==='sumiu'?ok({error:{message:'Transaction sumiu not found'}}):ok({result:params[1].until?[]:[{signature:'nova',blockTime:t}]});
if(method==='getTransaction')return ok({result:{blockTime:t,transaction:{message:{accountKeys:[{pubkey:W,signer:true}],instructions:[]}},meta:{err:null,fee:0,preBalances:[2e9],postBalances:[1e9],preTokenBalances:[],postTokenBalances:[{accountIndex:1,mint:M,owner:W,uiTokenAmount:{uiAmount:1000}}]}}});return ok({result:null})};`);
  const p = spawnSync(process.execPath, ['--import', path.join(dv7, 'rede.mjs'), new URL('./ao-vivo.mjs', import.meta.url).pathname, '0.1'], { env: { ...process.env, FARO_PUSH_DIR: dv7, FARO_GT_DIR: dv7, FARO_AOVIVO_SEG: '1', SOLANA_RPC_URL: 'https://robo.teste/', FARO_WALLET: '' }, encoding: 'utf8', timeout: 30000 });
  const vivo = JSON.parse(await rf(path.join(dv7, 'ao-vivo.json'), 'utf8'));
  assert.equal(vivo.lastSig[W], 'nova', p.stdout + p.stderr); assert.match(p.stdout, /comprou/); assert.equal(vivo.saude.rapidas, 1);
  console.log('Teste da revisão geral de 22/12: ok');
}

// 22/12 (pedido da Kerah): vendas que o robô não leu (SHRINCS e outras) são recuperadas pela conta da moeda na blockchain
{
  const A = await import('./api.mjs'), D = 'DonaTeste', T0 = Date.now(), seg = Math.floor(T0 / 1000) - 86400, fetchAntes = globalThis.fetch;
  // transação de mentira: variação de SOL da dona e da moeda dela
  const tx = (at, mint, conta, antes, depois, dSol, { quem = D, inst = [] } = {}) => ({ blockTime: at, transaction: { message: { accountKeys: [...new Set([quem, D, conta || 'x'])].map((pubkey) => ({ pubkey })), instructions: inst } },
    meta: { err: null, fee: 0, preBalances: quem === D ? [1e9, 0] : [0, 1e9, 0], postBalances: quem === D ? [1e9 + Math.round(dSol * 1e9), 0] : [0, 1e9 + Math.round(dSol * 1e9), 0],
      preTokenBalances: conta ? [{ accountIndex: quem === D ? 1 : 2, mint, owner: D, uiTokenAmount: { uiAmount: antes } }] : [], postTokenBalances: conta ? [{ accountIndex: quem === D ? 1 : 2, mint, owner: D, uiTokenAmount: { uiAmount: depois } }] : [] } });
  const TX = {}, CONTA = {}, ops = [];
  const moeda = (m, venda) => { const c = 'conta' + m; TX['c' + m] = tx(seg, m, c, 0, 1000, -0.05); CONTA[c] = [{ signature: 'c' + m, blockTime: seg }]; ops.push({ sig: 'c' + m, at: seg * 1000, mint: m, tokens: 1000, sol: -0.05, solUsd: 60, px: 1, k: 1 });
    if (venda) { TX['v' + m] = venda(c); CONTA[c].unshift({ signature: 'v' + m, blockTime: seg + 600 }); } };
  moeda('NORMAL', (c) => tx(seg + 600, 'NORMAL', c, 1000, 0, 0.0143));
  moeda('DEPOIS', (c) => tx(seg + 600, 'DEPOIS', c, 1000, 0, 0)); TX.pagou = tx(seg + 700, null, null, 0, 0, 0.03, { quem: 'Pagadora' });
  moeda('QUEIMA', (c) => tx(seg + 600, 'QUEIMA', c, 1000, 0, 0, { inst: [{ program: 'spl-token', parsed: { type: 'burn', info: { mint: 'QUEIMA' } } }] }));
  moeda('ENVIOU', (c) => tx(seg + 90000, 'ENVIOU', c, 1000, 0, 0)); // saiu sem dinheiro nenhum: não inventa resultado
  moeda('METADE', (c) => tx(seg + 600, 'METADE', c, 1000, 400, 0.02));
  moeda('AINDATEM', null); moeda('SEMHIST', null); CONTA.contaSEMHIST = [];
  const resp = (j) => ({ ok: true, status: 200, json: async () => j });
  globalThis.fetch = async (url, o) => { const { method, params } = JSON.parse(o.body);
    if (method === 'getTransaction') return resp({ result: TX[params[0]] || null });
    if (method === 'getSignaturesForAddress') return resp({ result: params[0] === D ? (params[1].until === 'vDEPOIS' ? [{ signature: 'pagou', blockTime: seg + 700 }] : []) : CONTA[params[0]] || [] });
    return resp({ result: null }); };
  const apiR = { ...api, getWalletHoldings: async () => [{ mint: 'AINDATEM', amount: 1000, decimals: 6 }], getWalletOps: async () => ({ ops: [], ins: [], lastSig: 'z' }), getPriceAt: async () => 60, acharOpsPerdidas: A.acharOpsPerdidas, linkDelayedProceeds: A.linkDelayedProceeds };
  let st = { wallet: { address: D, v: 4, lastSig: 'z', insScan: true, fixTaxa29: 1, ops } };
  const cfgR = { ...cfg, carteira: { ...cfg.carteira, enderecoPublico: D } };
  for (let i = 0; i < 3; i++) st = await runOnce({ api: apiR, cfg: cfgR, state: st, now: T0 + i * 120000 });
  globalThis.fetch = fetchAntes;
  const de = (m) => st.wallet.ops.filter((o) => o.mint === m && o.tokens < 0);
  assert.equal(de('NORMAL').length, 1); assert.ok(Math.abs(de('NORMAL')[0].sol - 0.0143) < 1e-6); assert.equal(de('NORMAL')[0].at, (seg + 600) * 1000);
  assert.ok(Math.abs(de('DEPOIS')[0].sol - 0.03) < 1e-6, 'dinheiro que chegou noutra transação'); assert.equal(de('DEPOIS')[0].linkSig, 'pagou');
  assert.equal(de('QUEIMA')[0].queimada, 1); assert.equal(de('QUEIMA')[0].sol, 0);
  for (const m of ['ENVIOU', 'METADE', 'AINDATEM', 'SEMHIST']) assert.equal(de(m).length, 0, `${m} não ganha venda inventada`);
  assert.match(st.wallet.semVenda.ENVIOU.motivo, /sem o valor/); assert.match(st.wallet.semVenda.METADE.motivo, /falta parte/); assert.match(st.wallet.semVenda.SEMHIST.motivo, /histórico completo/);
  assert.ok(!st.wallet.semVenda.AINDATEM && !st.wallet.semVenda.NORMAL);
  assert.equal(st.wallet.semVenda.ENVIOU.n, 1, 'só tenta de novo depois de 1 h');
  console.log('Teste das vendas recuperadas: ok');
}

// 22/12 (Kerah: sinais parados desde 19/12): leitura do dev fora do laço, dividida entre os processos, e AU3Ltb que compra
{
  const { mkdtemp, readFile: rf, writeFile: wf } = await import('node:fs/promises');
  const os = await import('node:os'), path = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const A = await import('./api.mjs'), BL = await import('./bloqueio.mjs');
  const antes = { arq: process.env.FARO_BLOQUEIO_ARQ, dir: process.env.FARO_PUSH_DIR };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'faro-dev-'));
  const AB = '123456789ABCDEFGHJKLMNPQRSTUVWXYZ', end = (p, n) => (p + AB[Math.floor(n / 33) % 33] + AB[n % 33]).padEnd(44, 'x');
  const DEV = end('DevLimpo', 1), RUIM = end('DevRuim', 1), DONO = end('Dono', 1), PAGA = end('Paga', 1), POOL = end('Poo', 1), dorme = (ms) => new Promise((r) => setTimeout(r, ms));
  process.env.FARO_PUSH_DIR = dir; process.env.FARO_BLOQUEIO_ARQ = path.join(dir, 'lista.json');
  await wf(process.env.FARO_BLOQUEIO_ARQ, JSON.stringify({ creators: [RUIM], donosBloqueados: [DONO] })); await BL.lerBloqueio({ forcar: true });

  // 1. O que outro processo gravou é lido, só o pedaço novo, sem linha pela metade
  const arq = path.join(dir, 'criadores.txt'), m1 = end('Moeda', 1), m2 = end('Moeda', 2), m3 = end('Moeda', 3);
  await wf(arq, `${m1} ${DEV}\n${m2} ${DEV.slice(0, 10)}`); await BL.lerCriadores();
  assert.equal(BL.creatorLembrado(m1), DEV); assert.equal(BL.creatorLembrado(m2), null, 'linha pela metade espera');
  await wf(arq, `${m1} ${DEV}\n${m2} ${DEV}\n`); await BL.lerCriadores(); assert.equal(BL.creatorLembrado(m2), DEV);
  BL.lembrarCreator(m3, DEV); await dorme(50); assert.ok((await rf(arq, 'utf8')).includes(`${m3} ${DEV}\n`), 'o que este processo descobre vai para o arquivo');

  // 2. Ordem das fontes e erros contados
  BL.resumoCreators();
  const cai = (t) => async () => { throw new Error(t); };
  assert.equal(await BL.resolverCreator(end('Fonte', 1), { buscar: cai('403 em https://x'), naBlockchain: cai('RPC pediu pausa (429)'), noRug: async () => ({ creator: DEV }) }), DEV);
  assert.equal(await BL.resolverCreator(end('Fonte', 2), { buscar: cai('403'), naBlockchain: async () => null, noRug: async () => ({}) }), null);
  assert.equal(BL.resumoCreators(), 'pump.fun 0 ok, 2 403 | blockchain 0 ok, 1 429, 1 sem dev | RugCheck 1 ok, 1 sem dev');

  // 3. Fila: várias por vez, não segura quem pediu, não repete a que acabou de falhar
  let juntas = 0, max = 0, n = 0; const lento = async (m) => { n++; juntas++; max = Math.max(max, juntas); await dorme(60); juntas--; if (m.startsWith('Fila')) { BL.lembrarCreator(m, DEV); return DEV; } return null; };
  const fila = Array.from({ length: 30 }, (_, i) => end('Fila', i)), t0 = Date.now();
  await BL.pedirCreators(fila, { esperaMs: 100, resolver: lento }); assert.ok(Date.now() - t0 < 200, 'devolve no prazo');
  await dorme(450); assert.equal(fila.filter((m) => BL.creatorLembrado(m)).length, 30, 'o resto continua por trás'); assert.equal(max, 6);
  n = 0; await BL.pedirCreators([end('Falha', 1)], { resolver: lento }); await BL.pedirCreators([end('Falha', 1)], { resolver: lento }); assert.equal(n, 1, 'espera antes de tentar de novo');

  // 4. Dev bloqueado segue barrado e dev sem leitura segue de fora
  const quieto = () => {}, ck = (mint) => BL.checarMoeda({ mint, funil: 'teste', log: quieto, resolver: false });
  BL.lembrarCreator(end('Ruim', 1), RUIM);
  const semRede = globalThis.fetch; globalThis.fetch = async () => { throw new Error('sem rede'); };
  assert.equal((await ck(end('Ruim', 1))).estado, 'bloqueada'); assert.equal((await ck(end('Falha', 1))).estado, 'desconhecido'); assert.equal((await ck(m1)).estado, 'ok');

  // 5. Origem da moeda (transações no formato das reais da AU3Ltb de 22/12)
  const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', bal = (o) => o.map(([owner, mint, q]) => ({ owner, mint, uiTokenAmount: { uiAmount: q } }));
  const tx = (ass, pre, post, sol = {}) => ({ transaction: { message: { accountKeys: [...ass.map((pubkey) => ({ pubkey, signer: true })), { pubkey: POOL }, { pubkey: DONO }] } }, meta: { err: null, fee: 5000, preBalances: [2e9, 2e9, 2e9], postBalances: [2e9 - (sol.pagou || 0) - 5000, 2e9, 2e9], preTokenBalances: bal(pre), postTokenBalances: bal(post) } });
  const compra = tx([PAGA], [[PAGA, USDC, 50], [POOL, 'M', 100]], [[PAGA, USDC, 2], [POOL, 'M', 0], [DONO, 'M', 100]]);
  const envio = tx([PAGA], [[PAGA, 'M', 100]], [[PAGA, 'M', 0], [DONO, 'M', 100]]), emSol = tx([PAGA], [[POOL, 'M', 100]], [[POOL, 'M', 0], [DONO, 'M', 100]], { pagou: 5e8 });
  const venda = tx([PAGA, DONO], [[DONO, 'M', 100]], [[POOL, 'M', 100]]), brinde = tx([PAGA], [[POOL, 'M', 100]], [[DONO, 'M', 100]], { pagou: 2039280 });
  assert.deepEqual([compra, envio, emSol, venda, brinde].map((t) => A.origemNaTx(t, DONO, 'M')), ['compra', 'transferencia', 'compra', null, 'transferencia']);

  // 6. Carteira bloqueada: comprou = não barra; recebeu = barra; sem leitura = espera e, na 3ª falha, barra
  const [mc, mt, mx] = [end('Compra', 1), end('Envio', 1), end('Muda', 1)]; for (const m of [mc, mt, mx]) BL.lembrarCreator(m, DEV);
  const ler = async () => [mc, mt, mx].map((mint) => ({ mint, conta: `c${mint}`, raw: '100', ui: 100 }));
  const origem = async (_c, _d, m) => { if (m === mx) throw new Error('429'); return m === mc ? 'compra' : 'transferencia'; };
  BL._zerarDonos(); let mapa = await BL.mintsDosDonos({ ler, origem });
  assert.deepEqual([...mapa.keys()], [mt]); assert.ok(BL.donoPendente(mx));
  assert.deepEqual([(await ck(mc)).estado, (await ck(mt)).estado, (await ck(mx)).estado], ['ok', 'bloqueada', 'desconhecido']);
  const L = await BL.lerBloqueio(); assert.equal(BL.motivoBloqueio({ mint: mc, creator: DEV, holders: [{ owner: DONO, pct: 3 }] }, L), null); assert.ok(BL.motivoBloqueio({ mint: mt, holders: [{ owner: DONO, pct: 3 }] }, L));
  const dn = Date.now; for (let i = 1; i <= 2; i++) { Date.now = () => dn() + i * 61000; mapa = await BL.mintsDosDonos({ ler, origem }); } 
  assert.ok(mapa.has(mx) && !BL.donoPendente(mx), '3 falhas: barra');
  Date.now = () => dn() + 200000; mapa = await BL.mintsDosDonos({ ler: async () => [{ mint: mc, conta: 'c', raw: '500', ui: 500 }], origem: async () => 'transferencia' }); assert.ok(mapa.has(mc), 'saldo subiu por transferência: passa a barrar'); Date.now = dn;

  // 7. Laço ao vivo de verdade com 300 compras presas: solta as que as Recém-lançadas conhecem, sem travar a volta
  const d7 = await mkdtemp(path.join(os.tmpdir(), 'faro-preso-')), at = Date.now() - 60000, presas = Array.from({ length: 300 }, (_, i) => ({ mint: end('Presa', i), symbol: `P${i}`, carteira: 'W', apelido: '🎯 W', sol: 1, at, sig: `s${i}` }));
  await wf(path.join(d7, 'ao-vivo.json'), JSON.stringify({ lastSig: {}, compras: [], esperaCreator: presas })); await wf(path.join(d7, 'lista.json'), JSON.stringify({ creators: [RUIM] }));
  await wf(path.join(d7, 'criadores.txt'), presas.slice(0, 200).map((c, i) => `${c.mint} ${i < 20 ? RUIM : DEV}\n`).join(''));
  await wf(path.join(d7, 'rede.mjs'), 'globalThis.fetch=async()=>{await new Promise((r)=>setTimeout(r,300));return {ok:false,status:403,json:async()=>({})};};');
  const p = spawnSync(process.execPath, ['--import', path.join(d7, 'rede.mjs'), new URL('./ao-vivo.mjs', import.meta.url).pathname, '0.1'], { env: { ...process.env, FARO_PUSH_DIR: d7, FARO_GT_DIR: d7, FARO_BLOQUEIO_ARQ: path.join(d7, 'lista.json'), SOLANA_RPC_URL: 'https://robo.teste/' }, encoding: 'utf8', timeout: 90000 });
  const v = JSON.parse(await rf(path.join(d7, 'ao-vivo.json'), 'utf8')), f7 = JSON.parse(await rf(path.join(d7, 'forca.json'), 'utf8').catch(() => '{}'));
  assert.equal(v.esperaCreator.length, 100, p.stdout + p.stderr); assert.match(p.stdout, /Leitura do dev: pump\.fun 0 ok, \d+ 403/); assert.ok(v.saude.voltaMs < 60000, `volta em ${v.saude.voltaMs} ms`); // antes passava de 8 min; o resto é a análise das 200 soltas de uma vez
  assert.ok(!v.compras.some((c) => presas.slice(0, 20).some((x) => x.mint === c.mint)), 'dev da lista negra continua fora'); void f7;

  globalThis.fetch = semRede; BL._zerarDonos();
  if (antes.arq) process.env.FARO_BLOQUEIO_ARQ = antes.arq; else delete process.env.FARO_BLOQUEIO_ARQ;
  if (antes.dir) process.env.FARO_PUSH_DIR = antes.dir; else delete process.env.FARO_PUSH_DIR;
  await BL.lerBloqueio({ forcar: true });
  console.log(`Teste da leitura do dev e da carteira que compra: ok (volta com 300 presas: ${(v.saude.voltaMs / 1000).toFixed(1)} s)`);
}

// 23/12 (Kerah): desde o nascimento, veredito das candidatas e simulação por dia
{
  const N = await import('./nascimento.mjs'), K = await import('./candidata.mjs');
  const { mkdtemp, readFile: rf, writeFile: wf, readdir } = await import('node:fs/promises'); const { gzipSync } = await import('node:zlib');
  const os = await import('node:os'), path = await import('node:path'); const { spawnSync } = await import('node:child_process');
  // 1. nascimento: pump.fun = 27,96 SOL; a 1ª vela manda; vela da migração (muito acima do lançamento) não vale
  let t = { mint: 'Xpump', priceUsd: 1.6776e-5 }; N.marcarNascimento(t, { solUsd: 60 }); assert.equal(Math.round(N.altaDoNascimento(t)), 900);
  N.marcarNascimento(t, { px0: 2e-6, at: 5, solUsd: 60 }); assert.deepEqual([t.nascPx, t.nascFonte, t.nascAt], [2e-6, 'grafico', 5]);
  t = { mint: 'Ypump' }; N.marcarNascimento(t, { px0: 6e-5, solUsd: 60 }); assert.equal(t.nascFonte, 'lancamento', 'vela da migração não é nascimento');
  t = { mint: 'Zoutra' }; N.marcarNascimento(t, { solUsd: 60 }); assert.equal(t.nascPx, undefined, 'sem dado: não inventa'); N.marcarNascimento(t, { px0: 3e-6 }); assert.equal(t.nascPx, 3e-6);
  // 2. veredito
  const boa = { holdMedSeg: 600, negMed: 3, pesoMelhor: 0.3, copiaN: 10, copiaLiq: 80, copiaSemTop: 20 }, real = { veredito: 'Candidata (lucro espalhado)', diasAtivos: 13 }, giro = { dia: 12, dias: 13 }, crit = { dias: 9, completo: true, giro: 8, maxCompras: 3, maxOps: 8, rajada: 0, holdMin: 30, realSol: 20, usdDia: 60, pesoMelhor: 0.3, vendidas: 12 };
  // 23/12 (critérios da Kerah): só com tudo medido, seletividade inclusive
  assert.equal(K.veredito({ ...boa, lixo: { n: 12, pct: 10 } }, { real: { ...real, crit }, giro }).v, 'sim'); assert.equal(K.veredito(boa, { real: { ...real, crit }, giro }).v, 'obs'); assert.equal(K.veredito({ ...boa, lixo: { n: 12, pct: 10 } }, { real: { ...real, crit: { ...crit, usdDia: -5 } }, giro }).v, 'nao'); assert.equal(K.veredito(boa, { real, giro }).v, 'obs'); assert.equal(K.veredito(boa, { giro }).v, 'obs', 'sem histórico completo não é "vale testar"');
  assert.match(K.veredito(boa, { real, giro: { dia: 3924 } }).motivos[0], /robô: ~3\.924 transações/); // GPLuq, medida em 23/12
  for (const x of [{ holdMedSeg: 4 }, { copiaLiq: -5 }, { pesoMelhor: 0.9 }, { espelho: { n: 5 } }, { negMed: 30 }]) assert.equal(K.veredito({ ...boa, ...x }, { real, giro }).v, 'nao', JSON.stringify(x));
  assert.equal(K.veredito(boa, { real: { veredito: 'Sniper (entra e sai rápido demais para copiar)', diasAtivos: 14 }, giro }).v, 'nao');
  const A = { a: [1000, 40], b: [2000, 40], c: [3000, 41] }, B = { a: [1500, 40], b: [2500, 42], c: [3900, 40] }, C = { a: [90000, 40], b: [95000, 40], c: [99000, 40] };
  assert.deepEqual(K.espelhadas([{ onde: A }, { onde: B }, { onde: C }]).map((x) => x?.n || 0), [2, 2, 0]);
  // 3. rodada inteira da simulação, em pasta separada e com rede de mentira: grava os dias, o nascimento e as candidatas
  const d = await mkdtemp(path.join(os.tmpdir(), 'faro-dias-')), dia = 86400000, ag = Date.now(), br = (ms) => new Date(ms - 3 * 3600000).toISOString().slice(0, 10);
  const reg = (mint, at) => ({ mint, symbol: mint, fim: { motivo: '16 h' }, vida: { nascAt: at - 60000, nascPx: 1.7e-6, topoPctNasc: 3413, topoPctCarteira: 25, minAteTopo: 9 }, ev: [['W1', 'c', at, 0.2]], linhas: [{ w: 'W1', e: '15s', at, r: { deg: 20 }, tags: {} }, { w: '_moeda', e: 'nasc', at, r: { deg: 9 }, tags: {} }], topos: { W1: { pct: 25, min: 9 } } });
  const { mkdir } = await import('node:fs/promises'); await mkdir(path.join(d, 'sim-arquivo'));
  await wf(path.join(d, 'sim-arquivo', `${br(ag - dia)}.jsonl.gz`), Buffer.concat([gzipSync(JSON.stringify(reg('KNOT', ag - dia)) + '\n'), gzipSync(JSON.stringify(reg('VELHA', ag - 40 * dia)) + '\n')]));
  const t1 = ag - 3 * 3600000, seg = Math.floor(t1 / 1000), cw = (b) => Object.fromEntries(['CartA', 'CartB'].map((w, i) => [w, { b: 10, l: 5, n: 2, b1: b + i * 1000, hold: 300, fundo: false, sand: false }]));
  const moeda = (m) => ({ mint: m, symbol: m, vistaAt: t1, ev: [{ w: 'W1', t: 'c', at: t1, sol: 0.2, sig: 's' }], pares: [{ addr: `p${m}`, dex: 'pumpswap', criada: t1 }], paresAt: ag, cw: cw(t1), trN: 20 });
  await wf(path.join(d, 'sim-vida.json'), JSON.stringify({ moedas: Object.fromEntries(['M1', 'M2', 'M3'].map((m) => [m, moeda(m)])), cart: {} }));
  await wf(path.join(d, 'roda.mjs'), `const V=[...Array(30)].map((_,i)=>[${seg}+i*60,2e-6*(1+i),2e-6*(1.1+i),2e-6*(0.95+i),2e-6*(1.05+i),100]).reverse();
globalThis.fetch=async(u,o)=>{u=String(u);const ok=(j)=>({ok:true,status:200,headers:{get:()=>null},json:async()=>j,text:async()=>JSON.stringify(j)});
if(/ohlcv/.test(u))return ok({data:{attributes:{ohlcv_list:V}}});if(o?.body)return ok({result:[...Array(1000)].map((_,i)=>({blockTime:Math.floor(Date.now()/1000)-i*30}))});return ok({});};
const {rodadaSimVida}=await import(${JSON.stringify(new URL('./sim-vida.mjs', import.meta.url).href)});
const tokens={M1:{mint:'M1',priceUsd:4e-5}},state={seguir:{W1:{apelido:'🎯 5Wd8 (sniper)'}},dexDiario:{historico:[]}};
let sv;for(let i=0;i<2;i++)sv=await rodadaSimVida({tokens,state,cfg:{},log:(m)=>console.log(m),solUsd:60});
console.log('SAIDA'+JSON.stringify({dias:sv.dias,cand:sv.candidatas,nasc:tokens.M1.nascPx,selet:sv.selet,quem:sv.topoCarteiras?.map((x)=>x.quem),lista:sv.lista[0]?.carteiras}));process.exit(0)`);
  const p = spawnSync(process.execPath, [path.join(d, 'roda.mjs')], { env: { ...process.env, FARO_PUSH_DIR: d, FARO_GT_DIR: d, FARO_SIM_DIAS: path.join(d, 'dias') }, encoding: 'utf8', timeout: 120000 });
  const r = JSON.parse((/SAIDA(.*)/.exec(p.stdout) || [])[1] || (() => { throw new Error(p.stdout + p.stderr); })());
  const hoje = br(t1), ontem = br(ag - dia);
  assert.deepEqual((await readdir(path.join(d, 'dias'))).sort(), [...new Set([ontem, hoje])].map((x) => `${x}.json`).sort(), 'só os dias dentro do limite');
  const jo = JSON.parse(await rf(path.join(d, 'dias', `${ontem}.json`), 'utf8')).moedas.find((x) => x.mint === 'KNOT'), jh = JSON.parse(await rf(path.join(d, 'dias', `${hoje}.json`), 'utf8')).moedas.find((x) => x.mint === 'M1');
  assert.deepEqual([jo.topoPctNasc, jo.rs['🎯 5Wd8'], jo.carteiras[0]], [3413, 20, '🎯 5Wd8']); assert.ok(jh.topoPctNasc > 1000 && jh.at === t1);
  assert.equal(r.nasc, 2e-6, 'preço de nascimento foi para a moeda'); assert.deepEqual(r.lista, ['🎯 5Wd8'], 'cada 🎯 com o próprio nome');
  assert.ok(r.selet.W1.n >= 1, 'seletividade saiu na rodada'); assert.equal(r.cand.length, 2); assert.ok(r.cand.every((x) => x.espelho?.n === 2 && x.veredito.v === 'nao' && x.giro.dia > 1000 && !x.onde), JSON.stringify(r.cand[0]));
  console.log('Teste do nascimento, das candidatas e da simulação por dia: ok');
}

// 23/12 (Kerah): seletividade, quanto lixo cada carteira compra
{
  const S = await import('./seletividade.mjs'), H = 3600000, at = 1.8e12, min = (i, o, c, h = Math.max(o, c), l = Math.min(o, c)) => [at / 1000 + i * 60, o, h, l, c, 1];
  const reta = (n, px) => Array.from({ length: n }, (_, i) => min(i, px, px)), ag = at + 3 * H;
  assert.equal(S.classificar(reta(180, 1), at, ag), 'ok'); assert.equal(S.classificar(reta(60, 1), at, at + H), null, 'viva e com menos de 2 h: espera');
  assert.equal(S.classificar(reta(10, 1), at, ag), 'parada', 'parou aos 10 min, sem cair');
  assert.equal(S.classificar([...reta(30, 1), min(30, 1, 0.45), ...reta(150, 0.45).map((v, i) => [v[0] + (31 + i) * 60, ...v.slice(1)])], at, ag), 'queda', '55% numa vela');
  const lenta = Array.from({ length: 150 }, (_, i) => { const p = Math.max(0.15, 1 - i * 0.017); return min(i, p + 0.01, p); });
  assert.equal(S.classificar(lenta, at, ag), 'queda', '-80% em 1 h sem voltar');
  assert.equal(S.classificar(lenta.map((v, i) => (i > 70 ? min(i, 0.6 + (i - 71) * 0.001, 0.7) : v)), at, ag), 'ok', 'voltou dentro de 2 h');
  assert.equal(S.classificar(reta(180, 1).map((v, i) => (i === 20 ? [v[0], 1, 1, 0.1, 1, 1] : v)), at, ag), 'ok', 'pavio não conta');
  assert.deepEqual([S.daVida({ morteAt: at + H / 2 }, at), S.daVida({ ultimaAt: at + 600000 }, at), S.daVida({ ultimaAt: at + 5 * H }, at)], ['queda', 'parada', 'ok']);
  assert.equal(S.primeiras([{ w: 'A', t: 'c', at: 1, sol: 0.01 }, { w: 'A', t: 'c', at: 2, sol: 1 }, { w: '_perfil:x', t: 'c', at: 1, sol: 1 }]).length, 0, 'poeira e perfil não contam');
  const B = { feitos: [], c: { A: {}, B: {}, C: {} } }; for (let i = 0; i < 20; i++) { B.c.A[`m${i}`] = [ag - i, i < 2 ? 'queda' : 'ok', 0, 10]; B.c.B[`m${i}`] = [ag - i - 900, i < 9 ? 'parada' : 'ok', 1, -15]; B.c.C[`m${i}`] = [ag - i - 90000, i < 6 ? 'parada' : 'ok', 0, null]; }
  B.c.A.velha = [ag - 20 * 24 * H, 'queda', 0, 1]; const r = S.resumir(B, ag);
  assert.deepEqual([r.A.selo, r.A.n, r.A.pct, r.B.selo, r.B.pct, r.C.selo], ['seletiva', 20, 10, 'lixo', 45, 'mista']); assert.equal(r.A.copiaMed, 6.5); assert.deepEqual([r.A.espelho, r.C.espelho], [['B'], undefined]);
  console.log('Teste da seletividade: ok');
}

// 23/12 (Kerah): dupla da mesma pessoa conta como uma carteira
{
  const { mkdtemp, writeFile: wf, readFile: rf } = await import('node:fs/promises'); const os = await import('node:os'), path = await import('node:path'); const { spawnSync } = await import('node:child_process');
  const D = await import('./duplas.mjs'), antes = process.env.FARO_PUSH_DIR, d = await mkdtemp(path.join(os.tmpdir(), 'faro-duplas-')); process.env.FARO_PUSH_DIR = d;
  assert.equal(D.contarPessoas(['A', 'B', 'C']), 3, 'sem arquivo, conta como antes');
  assert.deepEqual(D.agrupar([['B', 'C'], ['A', 'B'], ['X', 'Y']]), { A: 'A', B: 'A', C: 'A', X: 'X', Y: 'X' }, 'trio encadeado vira um');
  D.gravarDuplas({ A: { espelho: ['B'] }, B: { espelho: ['A'] }, C: {} });
  assert.deepEqual([D.contarPessoas(['A', 'B']), D.contarPessoas(['A', 'B', 'C']), D.unico('B'), D.unico('C')], [1, 2, 'A', 'C']);
  D.gravarDuplas({}); assert.equal(D.contarPessoas(['A', 'B']), 1, 'fora da medida do dia, a dupla continua valendo');
  D.gravarDuplas({}, Date.now() + 31 * 86400000); assert.equal(D.contarPessoas(['A', 'B']), 2, 'vence em 30 dias');
  // sinal de verdade: A e B compram juntas = 1 seguida; entra a C = 2. Rede de mentira
  D.gravarDuplas({ A: { espelho: ['B'] } });
  await wf(path.join(d, 'roda.mjs'), `globalThis.fetch=async()=>({ok:false,status:503,headers:{get:()=>null},json:async()=>({}),text:async()=>''});
const {rodadaForca}=await import(${JSON.stringify(new URL('./forca.mjs', import.meta.url).href)});const at=Date.now(),c=(carteira,apelido)=>({mint:'MintX',symbol:'X',carteira,apelido,at,sol:1});
await rodadaForca({novas:[c('A','⭐ 4Cec'),c('B','⭐ 7e1A'),c('A','⭐ 4Cec')],log:()=>{}});await rodadaForca({novas:[c('C','🎯 5Wd8')],log:()=>{}});process.exit(0)`);
  const p = spawnSync(process.execPath, [path.join(d, 'roda.mjs')], { env: { ...process.env, FARO_GT_DIR: d }, encoding: 'utf8', timeout: 60000 });
  const m = JSON.parse(await rf(path.join(d, 'forca.json'), 'utf8').catch(() => { throw new Error(p.stdout + p.stderr); })).moedas.MintX;
  assert.deepEqual([m.carteiras, m.estrelas, m.fontes], [['⭐ 4Cec', '🎯 5Wd8'], 1, 1]);
  if (antes) process.env.FARO_PUSH_DIR = antes; else delete process.env.FARO_PUSH_DIR;
  console.log('Teste das duplas: ok');
}

// 29/12 (Kerah: "cadê os sinais?"): simulação em silêncio das barradas por "envolvido", comparada com as livres
{
  const F = await import('./forca.mjs'), { mkdtemp, writeFile: wf, readFile: rf } = await import('node:fs/promises'); const os = await import('node:os'), path = await import('node:path'); const { spawnSync } = await import('node:child_process');
  const j = {}, T0 = 1.8e12, P0 = { px: 1, mcap: 9000, b5: 150, s5: 90 }, min = 60000;
  assert.deepEqual([F.abrirSombra(j, { mint: 'a', p: P0, g: 'barrada' }, T0), F.abrirSombra(j, { mint: 'a', p: P0, g: 'livre' }, T0), F.abrirSombra(j, { mint: 'b', p: { px: 0 }, g: 'livre' }, T0)], [true, false, false], 'uma vez por moeda');
  const x = j.sombra[0]; F.andarSombra(x, 0.8, T0 + min); assert.deepEqual([x.r, x.saida, !!x.fim], [-20, 'stop de -15%', false]); F.andarSombra(x, 2.5, T0 + 50 * min); F.andarSombra(x, undefined, T0 + 120 * min); assert.deepEqual([x.r, x.topo, !!x.fim], [-20, 150, true], 'bateu o stop, mas o topo segue contado');
  F.abrirSombra(j, { mint: 'c', p: P0, g: 'livre' }, T0); const y = j.sombra[1]; F.andarSombra(y, 2, T0 + min); F.andarSombra(y, 1.4, T0 + 2 * min); F.andarSombra(y, 1.4, T0 + 121 * min); assert.deepEqual([y.r, y.saida], [40, 'stop móvel (25% do topo)']);
  assert.deepEqual(F.resumoSombra(j.sombra), { barradas: { n: 1, abertas: 0, ganhou: 0, media: -23.5, dobrou: 1 }, livres: { n: 1, abertas: 0, ganhou: 1, media: 36.5, dobrou: 1 } });
  // de ponta a ponta, com rede de mentira: não avisa, não vira sinal, e a barrada continua até o fim mesmo banida
  const d = await mkdtemp(path.join(os.tmpdir(), 'faro-sombra-')), M1 = `${'B'.repeat(40)}pump`, M2 = `${'L'.repeat(40)}pump`, ENV = 'E'.repeat(44), DV = 'D'.repeat(44), dono = (o) => ({ r: { ok: true, alto: [], motivos: [], dev: DV, lpTravadaPct: 100, rede: { agoraPct: 0 }, holders: [{ owner: o, pct: 2 }] } });
  await wf(path.join(d, 'devs-bloqueados-auto.json'), JSON.stringify({ creators: {}, envolvidos: { [ENV]: { sym: 'X' } }, mints: {} }));
  await wf(path.join(d, 'roda.mjs'), `const [px,novas]=[Number(process.argv[2]),process.argv[3]==='1'],av=[];globalThis.fetch=async(u)=>/tokens\\/v1/.test(u)?{ok:true,status:200,json:async()=>['${M1}','${M2}'].map((a)=>({baseToken:{address:a,symbol:a[0]},priceUsd:px,marketCap:9000,liquidity:{usd:0},txns:{m5:{buys:150,sells:90}},volume:{m5:9000},pairCreatedAt:Date.now()-300000,pairAddress:'p'}))}:{ok:false,status:503,headers:{get:()=>null},json:async()=>({}),text:async()=>''};
const {rodadaForca}=await import(${JSON.stringify(new URL('./forca.mjs', import.meta.url).href)});await rodadaForca({novas:novas?['${M1}','${M2}'].map((mint)=>({mint,carteira:'A',apelido:'🎯 A',at:Date.now(),sol:1})):[],cfg:{forca:{leituraSeg:0}},log:()=>{},avisar:async(x)=>av.push(x)});console.log('avisos '+av.length);process.exit(0)`);
  const roda = (px, n) => { const p = spawnSync(process.execPath, [path.join(d, 'roda.mjs'), String(px), n ? '1' : '0'], { env: { ...process.env, FARO_PUSH_DIR: d, FARO_GT_DIR: d, FARO_JUP_GAP: '0' }, encoding: 'utf8', timeout: 90000 }); assert.match(p.stdout, /avisos 0/, p.stdout + p.stderr); }, le = async () => JSON.parse(await rf(path.join(d, 'forca.json'), 'utf8'));
  roda(1, true); await wf(path.join(d, 'analises-forca.json'), JSON.stringify({ [`dev:${M1}`]: { at: Date.now() + 1000, ...dono(ENV) }, [`dev:${M2}`]: { at: Date.now() + 1000, ...dono('O'.repeat(44)) } })); roda(1);
  let e = await le(); assert.deepEqual((e.sombra || []).map((s) => [s.mint, s.g, s.devOk, s.lpOk]), [[M1, 'barrada', true, true], [M2, 'livre', true, true]]); assert.equal(e.moedas[M1].fase, 'descartada', '02/01 06:50: envolvido descarta de novo, e segue medido à parte'); assert.equal(e.sinais.length, 0);
  await wf(path.join(d, 'devs-bloqueados-auto.json'), JSON.stringify({ creators: { [DV]: {} }, envolvidos: {}, mints: { [M1]: {}, [M2]: {} } })); roda(2.2); e = await le(); for (const s of e.sombra) s.at -= 121 * min; await wf(path.join(d, 'forca.json'), JSON.stringify(e)); roda(2); e = await le();
  assert.deepEqual(e.sombra.map((s) => [!!s.fim, s.topo, s.r]), [[true, 120, 100], [true, 120, 100]], 'segue até o fim mesmo com a moeda banida');
  console.log('Teste da simulação das barradas: ok');
}

// 29/12 (Kerah aprovou os 6 pontos): cópia ao vivo com preço justo, moeda sem liquidez = perda, vizinhas, prova dos 30 dias
{
  const V = await import('./prova.mjs'), Q = await import('./passado.mjs'), G = await import('./diamante.mjs'), S = await import('./sim-vida.mjs'), B = await import('./busca.mjs'), { mkdtemp, writeFile: wf, readFile: rf } = await import('node:fs/promises'); const os = await import('node:os'), path = await import('node:path'); const { spawnSync } = await import('node:child_process');
  assert.deepEqual([V.precoPago({ sol: 2, tokens: 1000 }, 60), V.pxEntrada(0.1, 0.12), V.pxEntrada(0.1, 0.08), V.pxEntrada(0.1, 9), V.pxEntrada(0.1, null), V.pxSaida(0.1, 0.08), V.pxSaida(0.1, 0.2)], [0.12, 0.12, 0.1, 0.1, 0.1, 0.08, 0.1], 'nunca mais barato que ela na entrada, nem mais caro na saída');
  // de ponta a ponta: o DexScreener chega atrasado (preço 1, ela pagou 2) e na venda mostra 3 (ela recebeu 2,2). A cópia dá +10%, não +200%
  const d = await mkdtemp(path.join(os.tmpdir(), 'faro-justo-')), SOLM = 'So11111111111111111111111111111111111111112';
  await wf(path.join(d, 'roda.mjs'), `const [px,liq,q]=[process.argv[2],Number(process.argv[3]),process.argv[4]];globalThis.fetch=async(u)=>/tokens\\/v1/.test(u)?{ok:true,status:200,json:async()=>u.includes('${SOLM}')?[{baseToken:{address:'${SOLM}'},quoteToken:{symbol:'USDC'},priceUsd:'100',liquidity:{usd:9e6}}]:['M1','M2'].map((a)=>({baseToken:{address:a,symbol:a},priceUsd:px,liquidity:{usd:liq}}))}:{ok:true,status:200,headers:{get:()=>null},json:async()=>({price:'100',data:{price:'100'},pairs:[{baseToken:{address:'${SOLM}',symbol:'SOL'},quoteToken:{symbol:'USDC'},priceUsd:'100',liquidity:{usd:9e6}}]}),text:async()=>'{}'};
const A=await import(${JSON.stringify(new URL('./api.mjs', import.meta.url).href)});console.log('sol',await A.getSolUsd());const {rodadaProva}=await import(${JSON.stringify(new URL('./prova.mjs', import.meta.url).href)});const b=(mint,o)=>({mint,carteira:'W',apelido:'🧪 W (em prova)',at:Date.now()-3000,...o});
await rodadaProva({novas:q==='c'?[b('M1',{sol:2,tokens:100,barrada:true}),b('M2',{sol:2,tokens:100})]:[],vendas:q==='v'?[b('M1',{sol:2.2,tokens:100,at:Date.now()})]:[],cfg:{prova:{leituraSeg:q==='l'?0:999}},log:()=>{}});process.exit(0)`);
  const roda = (...a) => { const p = spawnSync(process.execPath, [path.join(d, 'roda.mjs'), ...a.map(String)], { env: { ...process.env, FARO_PUSH_DIR: d, FARO_GT_DIR: d }, encoding: 'utf8', timeout: 60000 }); assert.match(p.stdout, /sol 100/, p.stdout + p.stderr); };
  roda(1, 9000, 'c'); roda(3, 9000, 'v'); roda(3, 5, 'l'); const w = JSON.parse(await rf(path.join(d, 'prova.json'), 'utf8')).carteiras.W; assert.deepEqual(w.ops.map((o) => [o.mint, o.pct, o.motivo, o.v, o.barrada]), [['M1', 10, 'ela vendeu', 2, 1], ['M2', -100, 'liquidez sumiu', 2, undefined]]);
  // cópia no passado: parou de negociar dentro da janela e está sem liquidez = perde tudo; com liquidez, na pump ou já vendida, não muda
  const at = 1.8e12, ag = at + 20 * 3600000, vel = [0, 1, 2, 3, 4].map((i) => [at / 1000 + i * 60, 1.2, 1.2, 1.18, 1.2]), P0 = { X: { liq: 0, liqSol: 0 }, Y: { liq: 9000, liqSol: 90 } };
  assert.deepEqual([Q.semLiquidez('X', P0), Q.semLiquidez('Y', P0), Q.semLiquidez('Z', P0), Q.semLiquidez('Zpump', P0), Q.semLiquidez('X', null), Q.semLiquidez('X', {})], [true, false, true, false, false, false]);
  assert.deepEqual([Q.dobrar(vel, at, true, ag), Q.dobrar(vel, at, false, ag) > -10, Q.copiar(vel, at, [], true, ag), Q.copiar(vel, at, [at + 120000], true, ag) > -10, Q.dobrar(vel, at, true, at + 600000) > -10], [-100, true, -100, true, true]);
  assert.deepEqual([S.congelou({ mint: 'X', fim: { motivo: 'parou de negociar' }, pares: [{ dex: 'meteora' }] }), S.congelou({ mint: 'Xpump', fim: { motivo: 'parou de negociar' }, pares: [{ dex: 'pumpswap' }] }), S.congelou({ mint: 'X', fim: { motivo: 'parou de negociar' }, pares: [{ dex: 'pumpfun' }] }), S.congelou({ mint: 'X', pares: [{ dex: 'meteora' }] })], [true, false, false, false]);
  const seca = { mint: 'X', fim: { motivo: 'parou de negociar' }, ev: [['V', 'v', 9, 1]], linhas: [{ w: 'V', at: 5, r: { junto: 40, m100: 60 } }, { w: 'N', at: 5, r: { junto: 40, m100: 100 } }, { w: 'S', at: 5, r: { junto: -15, m100: -20 } }] }; assert.deepEqual(G.corrigirSecas(seca).map((x) => [x.r.junto, x.r.m100]), [[40, -100], [-100, 100], [-15, -100]]);
  // vizinhas: só das boas, uma de cada por vez, sem repetir
  const L = (c, sem3, moedas, v = 'obs') => ({ carteira: `${c}aaaa`, veredito: { v }, hist: { moedas, passado: { n: 12, sem3 } } }); assert.deepEqual(B.moedasVizinhas({ linhas: [L('A', 3, ['m1', 'm2', 'm3']), L('B', -3, ['x']), L('C', -1, ['m1', 'm4'], 'sim')], moedas: { m2: {} } }, 3).map((x) => [x.mint, x.viz]), [['m1', 'Aaaa'], ['m4', 'Caaa'], ['m3', 'Aaaa']]);
  // prova dos 30 dias: mede só o que ela comprou antes dos últimos 14 dias; prejuízo ali = sorte, não entra em teste
  const DD = 86400000, T = 1.8e12, tr = (m, dias, buy = true) => ({ signature: `${m}${dias}${buy}`, mint: m, is_buy: buy, sol_amount: 1, token_amount: 10, timestamp: T - dias * DD }); let pedido = null;
  const r30 = await B.lerAntes(async () => ({ trades: [tr('nova', 3), tr('velha', 20), tr('velha', 19, false), tr('meio', 16)] }), 'W', { agora: T, solUsd: 60, medirEntradas: async (e) => { pedido = e.map((x) => x[0]); return { passado: { n: 2, media: 7 }, dobra: { n: 2 }, lixo: { pct: 0 } }; }, velas: () => null, precosDe: async () => ({}) }); assert.deepEqual([pedido, r30.n, r30.media, r30.moedas], [['meio', 'velha'], 2, 7, ['nova']]);
  assert.deepEqual([B.sorte({ antes: { n: 9, media: -3, dobra: { media: -5 } } }), B.sorte({ antes: { n: 9, media: -3, dobra: { media: 5 } } }), B.sorte({ antes: { n: 5, media: -3 } }), B.sorte({})], [true, false, false, false]);
  const ds = await mkdtemp(path.join(os.tmpdir(), 'busca-30-')), e1 = process.env.FARO_ESTADO; process.env.FARO_ESTADO = ds; const cr = { dias: 10, janela: 14, completo: true, giro: 8, maxCompras: 2, maxOps: 4, rajada: 0, holdMin: 90, realSol: 5, abertoSol: 0, nuncaVendeu: 1, semPreco: 0, usdDia: 20, pesoMelhor: 0.4, vendidas: 20, ganhou: 12, gestao: { media: 9, semMelhor: 2 } }, ln = (c) => ({ carteira: c, at: T, onde: [], veredito: { v: 'obs', motivos: [] }, hist: { crit: cr, lixo: { n: 18, pct: 20 }, dobra: { n: 18, sim: 9, pct: 50, media: 20 }, passado: { n: 18, dias: 7, media: 6, sem3: -2, m1: 1, m2: 1 } } });
  await wf(path.join(ds, 'busca-carteiras.json'), JSON.stringify({ vistas: { boa: { at: T, v: 'obs' }, sorte: { at: T, v: 'obs' } }, moedas: {}, linhas: [ln('sorte'), ln('boa')] })); const seg = []; const j30 = await B.passada({ dx: async () => ({ monthly_remaining: 0 }), st: async () => ({ trades: [], hasNextPage: false }), lerAntes: async (_, c) => ({ n: 10, media: c === 'boa' ? 4 : -9, dobra: { media: -1 }, moedas: ['k'] }), sementes: [], historico: [], fora: new Set(), venc: () => ({ c: {}, moedas: {} }), guardarTop: () => {}, buscarPools: async () => null, seguir: async (c) => { seg.push(c); return true; } }, T + 1000);
  { const lido = [], dF = { dx: async () => ({ monthly_remaining: 0 }), st: async () => ({ trades: [], hasNextPage: false }), medir: async (_, c) => { if (c === 'ruim') throw new Error('sem gráfico'); lido.push(c); return { passado: { n: 9, media: 12 }, dobra: { n: 9 }, copias: [[T - 1, 5, 'm1']] }; }, lerAntes: async () => ({ n: 11, media: -2, moedas: [], copias: [[T - 2e9, -3, 'm0']] }), emTeste: ['f1', 'ruim', 'f2'], sementes: [], historico: [], fora: new Set(['f1', 'f2', 'ruim']), venc: () => ({ c: {}, moedas: {} }), guardarTop: () => {}, buscarPools: async () => null }; await B.passada(dF, T + 2000); await B.passada(dF, T + 3000); const F = JSON.parse(await rf(path.join(ds, 'busca-carteiras.json'), 'utf8')).final; assert.deepEqual([lido, F.f1.passado.media, F.f1.antes.media, F.f1.antes.moedas, F.ruim.at], [['f1', 'f2'], 12, -2, undefined, undefined], 'as que já estão em teste são medidas uma vez');
    assert.deepEqual([F.f1.copias, F.f1.antes.copias, F.f1.desde], [{ m0: [T - 2e9, -3], m1: [T - 1, 5] }, undefined, T + 2000]);
    { const J = JSON.parse(await rf(path.join(ds, 'busca-carteiras.json'), 'utf8')); for (const w of ['f1', 'f2']) { delete J.final[w].copias; delete J.final[w].desde; } J.final.f2.passado.media = -1; await wf(path.join(ds, 'busca-carteiras.json'), JSON.stringify(J)); lido.length = 0; await B.passada(dF, T + 4000); const G2 = JSON.parse(await rf(path.join(ds, 'busca-carteiras.json'), 'utf8')).final; assert.deepEqual([lido, G2.f1.desde, Object.keys(G2.f1.copias)], [['f1'], T + 2000, ['m0', 'm1']], 'relida só quem ainda pode subir, sem mudar a data da escolha'); } }
  assert.deepEqual([seg, j30.linhas.map((l) => [l.carteira, l.antes.media, l.sorte]).sort()], [['boa'], [['boa', 4, false], ['sorte', -9, true]]]); if (e1 === undefined) delete process.env.FARO_ESTADO; else process.env.FARO_ESTADO = e1;
  console.log('Teste do preço justo, das secas e da prova dos 30 dias: ok');
}

// 23/12 (Kerah): Achar carteiras desta moeda, com Dexploit e DexScreener de mentira
{
  const { mkdtemp, readFile: rf, writeFile: wf } = await import('node:fs/promises'); const os = await import('node:os'), path = await import('node:path');
  const d = await mkdtemp(path.join(os.tmpdir(), 'faro-achar-')), env0 = { ...process.env }, fetch0 = globalThis.fetch;
  Object.assign(process.env, { FARO_ESTADO: d, FARO_ACHAR: path.join(d, 'achar.json'), DEXPLOIT_KEY: 'k' });
  const V = await import('./vencedoras.mjs'), A = await import('./achar.mjs'), M = await import('./manual.mjs');
  const w = (l) => l.repeat(40), t = (wallet, x = {}) => ({ wallet, realized_sol: 5, total_buy_count: 2, total_sell_count: 3, cost_basis_sol: 0, tags: ['insider'], ...x });
  // custo 0 (já vendeu tudo) não pode tirar ninguém: foi o erro da primeira análise
  const { f, boas } = V.funil([t(w('A')), t(w('B'), { tags: ['dev'] }), t(w('C'), { tags: ['bot'] }), t(w('D'), { total_buy_count: 0 }), t(w('E'), { total_buy_count: 120 }), t(w('F'), { realized_sol: -1 })]);
  assert.deepEqual(f, { total: 6, dev: 1, robo: 1, semCompra: 1, muitas: 1, semLucro: 1, ok: 1 }); assert.equal(boas[0].carteira, w('A'));
  const ag = Date.now(); V.lembrarVencedoras(d, [['M1', { nome: 'UM', at: ag, traders: [t(w('A')), t(w('G'))] }], ['M0', { nome: 'VELHA', at: ag - 31 * 86400000, traders: [t(w('A'))] }]], ag);
  assert.deepEqual(Object.keys(V.lerVencedoras(d).c[w('A')]), ['M1'], 'moeda de mais de 30 dias sai');
  assert.deepEqual(A.ordenar([V.normal(t(w('H'), { realized_sol: 50 })), V.normal(t(w('A')))], V.lerVencedoras(d), 'M2').map((x) => x.carteira[0]), ['A', 'H'], 'quem se repete passa na frente');
  const K = await import('./criterio.mjs'), D1 = 86400000, h1 = 3600000;
  const bom = { dias: 9, completo: true, giro: 8, maxCompras: 3, maxOps: 8, rajada: 0, holdMin: 30, realSol: 20, abertoSol: -1, nuncaVendeu: 1, semPreco: 0, usdDia: 60, pesoMelhor: 0.3, vendidas: 12 }, lixoOk = { n: 12, pct: 10 };
  const ver = (x, lixo = lixoOk) => A.vereditoAchar({ crit: { ...bom, ...x }, lixo, passado: { n: 20, dias: 9, media: 12, sem3: 4, m1: 10, m2: 14 } }).v; assert.equal(A.vereditoAchar({ crit: bom, lixo: lixoOk }).v, 'obs', 'sem copiar o passado não sai Vale testar');
  assert.deepEqual([ver({}), ver({ dias: 5 }), ver({ dias: 6 }), ver({ usdDia: 9 }), ver({ usdDia: -3 }), ver({ usdDia: null }), ver({ holdMin: 3 }), ver({ giro: 25 }), ver({ giro: 54 }), ver({ pesoMelhor: 0.9 }), ver({ pesoMelhor: 0.6 }), ver({ vendidas: 5 })], ['sim', 'obs', 'sim', 'obs', 'nao', 'obs', 'nao', 'obs', 'nao', 'nao', 'obs', 'obs']);
  assert.deepEqual([ver({}, null), ver({}, { n: 5, pct: 0 }), ver({}, { n: 20, pct: 40 }), A.vereditoAchar(null).v], ['obs', 'obs', 'nao', 'obs'], 'sem seletividade medida nunca sai Vale testar');
  assert.deepEqual([ver({ maxCompras: 39, maxOps: 80, rajada: 4 }), ver({ maxCompras: 36, maxOps: 50, rajada: 16 }), ver({ maxCompras: 60, maxOps: 120, rajada: 3 })], ['sim', 'nao', 'nao'], 'recompra espalhada passa, rajada e mais de 100 operações não');
  // medida: 10 moedas, 8 vendidas com lucro e 2 nunca vendidas que morreram; quantidade nas duas unidades possíveis
  const ag0 = Date.parse('2026-12-23T15:00:00Z'), hist = (u) => Array.from({ length: 10 }, (_, i) => [{ mint: `m${i}`, is_buy: true, timestamp: ag0 - (i + 1) * D1, sol_amount: 1, token_amount: 1000 * u }, ...(i < 8 ? [{ mint: `m${i}`, is_buy: false, timestamp: ag0 - (i + 1) * D1 + h1, sol_amount: 1.5, token_amount: 1000 * u }] : [])]).flat(), px = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`m${i}`, { sol: 0.0002, liqSol: 100 }]));
  for (const u of [1, 1e6]) { const m = K.medir(hist(u), { agora: ag0, precos: px, solUsd: 100 }); assert.deepEqual([m.realSol, m.abertoSol, m.nuncaVendeu, m.usdDia, m.dias, m.holdMin, m.ganhou, m.vendidas, m.entradas.length, m.pequenasGanhou], [4, -1.8, 2, 16, 10, 60, 8, 8, 10, 8], `unidade ${u}`); }
  assert.equal(K.medir(hist(1), { agora: ag0, precos: null, solUsd: 100 }).usdDia, null, 'sem preço de hoje não inventa o lucro por dia');
  assert.equal(K.medir(hist(1), { agora: ag0, precos: { m8: { sol: 0.0002, liqSol: 9 } }, solUsd: 100 }).usdDia, null, 'poucas moedas com preço: a unidade fica em dúvida');
  const presente = K.medir([{ mint: 'r', is_buy: true, timestamp: ag0 - D1, sol_amount: 1, token_amount: 10 }, { mint: 'r', is_buy: false, timestamp: ag0 - h1, sol_amount: 150, token_amount: 1000 }, { mint: 'g', is_buy: false, timestamp: ag0 - h1, sol_amount: 90, token_amount: 5 }], { agora: ag0, precos: {}, solUsd: 100 }); assert.deepEqual([presente.realSol, presente.pre], [0.5, 2], 'moeda recebida ou comprada antes não vira lucro (caso Rings)');
  assert.equal(K.rajada([0, 60000, 120000, 5e6]), 3);
  const vl = (fs) => fs.map((c, i) => [Math.floor(ag0 / 1000) - 86400 + i * 60, i ? fs[i - 1] : c, Math.max(c, i ? fs[i - 1] : c), c, c]), lx = (await (await import('./passado.mjs')).medirEntradas([['a', ag0 - D1], ['b', ag0 - D1], ['c', ag0 - D1]], async (m) => (m === 'c' ? null : vl(m === 'a' ? [1, 1.2, 0.3, ...Array(125).fill(0.1)] : Array(128).fill(1))), ag0)).lixo; assert.deepEqual(lx, { n: 2, de: 3, pct: 50 });
  // de ponta a ponta: link do par vira moeda, histórico das 2 boas, resultado gravado
  let rede = []; globalThis.fetch = async (u) => { u = String(u); rede.push(u); const ok = (j) => ({ ok: true, status: 200, json: async () => j });
    if (/dexscreener.*pairs/.test(u)) return ok({ pairs: [{ baseToken: { address: 'MintNova', symbol: 'NOVA' }, marketCap: 60000 }] });
    if (/credits/.test(u)) return ok({ monthly_remaining: 9000 }); if (/traders/.test(u)) return ok({ traders: [t(w('H'), { realized_sol: 50 }), t(w('A')), t(w('B'), { tags: ['dev'] })] });
    if (/pnl\/basic/.test(u)) return ok({ realized_usd: 900, win_rate: 0.6, sell_count: 40 });
    if (/So1111/.test(u)) return ok([{ baseToken: { address: 'So11111111111111111111111111111111111111112' }, quoteToken: { symbol: 'USDC' }, priceUsd: '100', liquidity: { usd: 1e6 } }]);
    if (/tokens\/v1/.test(u)) return ok(u.split('/').pop().split(',').map((m) => ({ baseToken: { address: m, symbol: m }, priceUsd: '0.02', liquidity: { usd: 90000 }, pairAddress: 'P' + m })));
    if (/datapi/.test(u)) { const to = Number(/to=(\d+)/.exec(u)[1]), at = to - 15 * 3600000; return ok({ candles: Array.from({ length: 1000 }, (_, i) => { const s = Math.floor(to / 1000) - (999 - i) * 60, p = s * 1000 < at + 5 * 60000 ? 1 : 1.6; return { time: s, open: p, high: p, low: p, close: p, volume: 1 }; }) }); }
    if (/trades/.test(u)) return ok({ trades: Array.from({ length: 10 }, (_, i) => [{ mint: `m${i}`, is_buy: true, timestamp: ag - (i + 1) * 86400000, sol_amount: 1, token_amount: 5000, signature: `c${i}` }, { mint: `m${i}`, is_buy: false, timestamp: ag - (i + 1) * 86400000 + 1800000, pnl_delta_sol: 0.5, sol_amount: 1.5, token_amount: 5000, signature: `v${i}` }]).flat() });
    return { ok: false, status: 404, json: async () => ({}) }; };
  let x = await A.acharNaMoeda('ParX', ag, { log: () => {}, pausa: 0 });
  assert.deepEqual([x.status, x.sym, x.mint, x.f.ok, x.repetem, x.linhas.map((l) => l.carteira[0]), x.linhas[0].veredito.v, x.linhas[0].hist.holdMin, x.chamadas], ['pronto', 'NOVA', 'MintNova', 2, 1, ['A', 'H'], 'sim', 30, 6]);
  assert.equal(JSON.parse(await rf(path.join(d, 'achar.json'), 'utf8')).moedas[0].status, 'pronto'); assert.ok(V.lerVencedoras(d).c[w('H')].MintNova, 'a moeda pedida entra na memória');
  rede = []; x = await A.acharNaMoeda('ParY', ag, { log: () => {}, pausa: 0 }); assert.equal(rede.filter((u) => /wallets/.test(u)).length, 0, 'histórico de até 7 dias não gasta chamada');
  // regra antiga: Vale testar cai para Observar e só essa carteira é lida de novo, sem baixar o Top 100
  const velho = { at: 1, moedas: [{ pedido: 'ParV', status: 'pronto', sym: 'V', f: { ok: 1, total: 1 }, repetem: 0, pedidoAt: 1, prontoAt: 5, at: 5, linhas: [{ carteira: w('S'), onde: [], hist: { at: 1 }, veredito: { v: 'sim', motivos: [] } }, { carteira: w('T'), onde: [], hist: null, veredito: { v: 'nao', motivos: ['x'] } }] }] };
  assert.equal(A.regraNova(velho), 1); assert.deepEqual(velho.moedas[0].linhas.map((l) => l.veredito.v), ['obs', 'nao']); assert.equal(A.pendentes({ ParV: { at: 1 } }, velho).length, 1); await wf(path.join(d, 'achar.json'), JSON.stringify(velho));
  rede = []; x = await A.acharNaMoeda('ParV', 1, { log: () => {}, pausa: 0 }); assert.deepEqual([x.status, x.remedir, x.linhas[0].veredito.v, x.linhas[1].veredito.v, rede.some((u) => /traders/.test(u)), A.pendentes({ ParV: { at: 1 } }, { moedas: [x] }).length], ['pronto', undefined, 'sim', 'nao', false, 0]);
  { // 31/12: depois das 12 melhores, lê todas as que dão para copiar
    const nv = { at: 1, moedas: [{ pedido: 'ParK', status: 'pronto', regra: A.REGRA, mint: 'MintK', sym: 'K', f: { ok: 2, total: 3 }, repetem: 0, pedidoAt: 1, prontoAt: 5, at: 5, linhas: [{ carteira: w('K'), onde: [], hist: null, veredito: { v: 'obs', motivos: ['x'] } }] }, { pedido: 'Erro', status: 'erro' }] };
    assert.deepEqual(A.paraCompletar(nv), ['ParK']); await wf(path.join(d, 'achar.json'), JSON.stringify(nv)); const f0 = globalThis.fetch; let bas = 0, dado = 4000, cai = false; globalThis.fetch = async (u) => { u = String(u); const ok = (x) => ({ ok: true, status: 200, json: async () => x }); if (/MintK\/traders/.test(u)) return ok({ traders: [t(w('K')), t(w('L')), t(w('B'), { tags: ['dev'] })] }); if (/credits/.test(u)) return ok({ monthly_remaining: dado }); if (cai && /wallets/.test(u)) return { ok: false, status: 500, json: async () => ({}) }; if (/basic/.test(u)) bas++; return f0(u); };
    dado = 100; let y = await A.completarMoeda('ParK', { log: () => {}, pausa: 0 }); assert.equal(bas, 0, 'sem cota não gasta'); assert.match(y.aviso, /cota/); assert.equal(A.paraCompletar({ moedas: [y] }).length, 0, 'espera para tentar de novo'); dado = 9000; delete y.adiado; await wf(path.join(d, 'achar.json'), JSON.stringify({ moedas: [y] }));
    y = await A.completarMoeda('ParK', { log: () => {}, pausa: 0, parar: async () => true }); assert.ok(!y.completa); assert.equal(bas, 0, 'pedido novo passa na frente');
    y = await A.completarMoeda('ParK', { log: () => {}, pausa: 0 }); assert.ok(y.completa); assert.equal(bas, 2); assert.deepEqual(y.linhas.map((l) => [l.carteira[0], l.veredito.v]).sort(), [['K', 'sim'], ['L', 'sim']], 'entra até quem não se repete'); assert.equal(y.lendo, undefined); assert.equal(y.aviso, undefined); assert.equal(A.paraCompletar({ moedas: [y] }).length, 0); globalThis.fetch = f0; }
  // cota no fim: para antes de gastar
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ monthly_remaining: 100 }) }); rede = [];
  x = await A.acharNaMoeda('ParZ', ag, { log: () => {}, pausa: 0 }); assert.deepEqual([x.status, x.chamadas, /cota/.test(x.erro)], ['erro', 1, true]);
  const J = { moedas: [{ pedido: 'a', status: 'pronto', pedidoAt: 1, prontoAt: 10 }, { pedido: 'b', status: 'rodando', pedidoAt: 1, tentativas: 2 }, { pedido: 'c', status: 'erro', pedidoAt: 1, prontoAt: 10 }] };
  assert.deepEqual(A.pendentes({ a: { at: 20 }, b: { at: 1 }, c: { at: 20 }, d: { at: 5 } }, J).map((y) => y[0]), ['d', 'c'], 'não refaz antes de 1 h nem insiste para sempre');
  const lim = (erro, at) => A.pendentes({ a: { at: 1 } }, { moedas: [{ pedido: 'a', status: 'erro', erro, pedidoAt: 1, prontoAt: at, at }] }).length;
  assert.deepEqual([lim('limite de 10 moedas por dia. Tente amanhã', Date.now()), lim(`limite de ${A.MOEDAS_DIA} moedas por dia. x`, Date.now()), lim(`limite de ${A.MOEDAS_DIA} moedas por dia. x`, Date.now() - 86400000)], [1, 0, 1], 'limite: volta quando muda ou no dia seguinte, sem repetir em laço');
  const dz = Date.parse('2026-12-23T14:00:00Z'); assert.deepEqual([A.restam(3658, dz), A.restam(1700, dz), A.restam(10000, Date.parse('2027-01-01T14:00:00Z')), A.restam(null)], [13, 0, 28, null], 'guarda a análise diária até o fim do mês');
  // o pedido não pode virar análise de segurança na rodada, nem sumir quando ela toca em Analisar
  const antes = await M.lerAnalisar(); await M.pedirAnalise(w('P'), M.ACHAR); await M.pedirAnalise(w('Q'), 'QQQ');
  assert.deepEqual([!!(await M.lerAnalisar())[w('P')], !!(await M.lerAnalisar())[w('Q')], !!(await M.lerPedidosAchar())[w('P')], !!(await M.lerPedidosAchar())[w('Q')]], [false, true, true, false]); assert.ok(antes);
  // pista da H9ku: só moeda nova, na faixa, com os custos
  const S = await import('./sim-vida.mjs'), H = S.PISTAS[0].carteira, l = (at, mcap, deg, o = {}) => ({ w: H, e: '15s', at, aberta: false, r: { deg }, tags: { mcap }, ...o }), db = { pistas: { 'h9ku-15-50': { desde: 100, c: {} } }, moedas: { a: { mint: 'a', an: { linhas: [l(200, 20000, 20)] } }, b: { mint: 'b', an: { linhas: [l(50, 20000, 90)] } }, c: { mint: 'c', an: { linhas: [l(200, 60000, 90)] } }, d: { mint: 'd', an: { linhas: [l(200, 20000, 90, { aberta: true })] } } } };
  const p = S.anotarPistas(db, 300)[0]; assert.deepEqual([p.n, p.media, p.acerto], [1, 16.5, 100]); db.moedas = {}; assert.equal(S.anotarPistas(db, 400)[0].n, 1, 'moeda que sai da simulação continua contada');
  globalThis.fetch = fetch0; for (const k of ['FARO_ESTADO', 'FARO_ACHAR', 'DEXPLOIT_KEY']) if (env0[k] == null) delete process.env[k]; else process.env[k] = env0[k];
  console.log('Teste do Achar carteiras: ok');
}

// 24/12 (Kerah): gráficos pela Jupiter, cópia no passado e busca automática
{
  const J = await import('./velas.mjs'), P = await import('./passado.mjs'), A = await import('./api.mjs'), B = await import('./busca.mjs'), { mkdtemp, rm, readFile: rf } = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const fetch0 = globalThis.fetch, T = Date.parse('2026-12-24T15:00:00Z'), MN = 60000, DD = 86400000; let st = 200, n = 0;
  globalThis.fetch = async () => { n++; return { ok: st === 200, status: st, json: async () => ({ candles: [{ time: 120, open: 1, high: 2, low: 1, close: 2, volume: 5 }, { time: 60, open: 1, high: 1, low: 1, close: 1 }, { time: 180, open: 1, high: 1, low: 1, close: 0 }] }) }; };
  J.zerarPausa(); assert.deepEqual(await J.velasJup('m', { ate: 1e6 }), [[60, 1, 1, 1, 1, 0], [120, 1, 2, 1, 2, 5]], 'em ordem e sem vela quebrada'); st = 404; assert.equal(await J.velasJup('m'), null);
  st = 429; n = 0; await assert.rejects(J.velasJup('m'), /429/); await assert.rejects(J.velasJup('m'), /pausa/); assert.equal(n, 1, 'em pausa não insiste'); J.zerarPausa(); globalThis.fetch = fetch0;
  // fila do GeckoTerminal: recusa estica, 10 min limpos encurtam, nunca passa de 10 por minuto
  const f = {}; assert.equal(A.gtIntervalo(f, T), 7000); A.gtEsticar(f, T); assert.equal(A.gtIntervalo(f, T + MN), 9800); assert.equal(A.gtIntervalo(f, T + 11 * MN), 8330); for (let i = 2; i < 12; i++) A.gtIntervalo(f, T + i * 11 * MN); assert.equal(f.gap, 6000); for (let i = 0; i < 9; i++) A.gtEsticar(f, T); assert.equal(f.gap, 20000);
  // espera na fila tem teto por processo: a rodada não trava
  assert.deepEqual([A.gtPodeEsperar(0, 'baixa', T), A.gtPodeEsperar(12000, 'baixa', T), A.gtPodeEsperar(7000, 'baixa', T + 9000), A.gtPodeEsperar(7000, 'baixa', T + 9000), A.gtPodeEsperar(0, 'baixa', T + 9000), A.gtPodeEsperar(7000, 'baixa', T + 121000), A.gtPodeEsperar(7000, 'alta', T + 400000), A.gtPodeEsperar(5000, 'alta', T + 400000)], [true, true, true, false, true, true, false, true]);
  // cópia no passado: entra 15 s depois, sai junto na 1ª venda dela, stop e custo
  const vl = (at, fs) => fs.map((c, i) => [at / 1000 + i * 60, i ? fs[i - 1] : c, Math.max(c, i ? fs[i - 1] : c), Math.min(c, i ? fs[i - 1] : c), c, 1]);
  assert.deepEqual([P.copiar(vl(T, [1, 1.2, 1.3, 1.1, 1]), T, [T + 5000, T + 2 * MN]), P.copiar(vl(T, [1, 1.1, 0.5]), T, []), P.copiar(vl(T, [1, 1.1, 1.2]), T, []), P.copiar([], T)], [16.5, -18.5, 16.5, null]);
  const L = (k, g) => Array.from({ length: k }, (_, i) => [T - i * DD / 2, g(i)]), av = (l) => { const r = P.avaliarPassado(P.resumir(l)); return r.nao.length ? 'nao' : r.obs.length ? 'obs' : 'ok'; };
  assert.deepEqual([av(L(9, () => 50)), av(L(15, () => -2)), av(L(12, () => -2)), av(L(20, () => 3)), av(L(20, () => 12)), av(L(20, (i) => (i < 3 ? 200 : -5))), av(L(20, (i) => (i < 10 ? 40 : -2)))], ['obs', 'nao', 'obs', 'obs', 'ok', 'obs', 'obs']);
  // triagem com 1 chamada
  const tr = (k, porDia, hold) => Array.from({ length: k }, (_, i) => { const b = T - Math.floor(i / porDia) * DD - (i % porDia) * MN * 5; return [{ mint: `m${i}`, is_buy: true, timestamp: b - hold * MN, sol_amount: 1, token_amount: 1 }, { mint: `m${i}`, is_buy: false, timestamp: b, sol_amount: 1, token_amount: 1 }]; }).flat();
  assert.match(B.triar(tr(50, 50, 30), T), /gira demais/); assert.match(B.triar(tr(10, 2, 1), T), /rápida demais/); assert.equal(B.triar(tr(10, 2, 60), T), null); assert.match(B.triar(tr(4, 2, 60), T + 9 * DD), /parada/); assert.match(B.triar([], T), /sem negociações/);
  // cota: guarda a análise diária até o fim do mês e a reserva do Achar
  assert.deepEqual([B.folga(3400, 0, T), B.folga(1500, 0, T), B.folga(1450, 0, T), B.folga(9000, 297, T), B.folga(null, 10, T)], [300, 50, 0, 3, 290]);
  // fila: ordem, quem fica de fora e quem volta
  const venc = { moedas: { X: { nome: 'XIS' }, Y: { nome: 'YPS' }, V: { nome: 'VIVA' }, Z: { nome: 'ZE' } }, c: { rep: { X: [3, 5], Y: [9, 1] }, rob: { X: [1, 9], Y: [1, 9] }, viv: { V: [2, 4] }, so1: { Z: [1, 9] }, seg: { X: [1, 1], Y: [1, 1] }, sem: { X: [1, 1], Y: [1, 1] } } };
  const hist = [{ carteira: 'rob', veredito: 'Robô (não dá para copiar)' }, { carteira: 'ant', veredito: 'Observar' }], E0 = { vistas: {}, moedas: { V: { viva: true } } }, q = (E, ag = T) => B.montarFila({ E, venc, sementes: ['sem'], historico: hist, fora: new Set(['seg']), agora: ag }).map((x) => `${x.w}:${x.de}`);
  assert.deepEqual(q(E0), ['sem:semente', 'ant:antiga', 'rep:repetida', 'viv:viva']); assert.deepEqual(q({ ...E0, vistas: { sem: { at: T - 15 * DD, v: 'nao' }, ant: { at: T - 15 * DD, v: 'obs' }, rep: { at: T - DD, v: 'obs' } } }), ['ant:antiga', 'viv:viva'], 'reprovada só volta depois de 30 dias');
  const cfgB = JSON.parse(await rf(new URL('../config.json', import.meta.url), 'utf8')); assert.ok(cfgB.busca.maxRugcheckPorRodada > 0, 'o bloco busca do Radar não pode sumir'); assert.ok(cfgB.buscaCarteiras.carteiras.length >= 6);
  { const base = (x = {}, c = {}) => ({ carteira: 'FycY', at: T, onde: [], hist: { regra: 4, at: T, crit: { dias: 9, janela: 14, completo: true, giro: 7.7, maxCompras: 2, maxOps: 4, rajada: 0, holdMin: 36, realSol: 23, abertoSol: -20, nuncaVendeu: 2, semPreco: 0, usdDia: 10, pesoMelhor: 0.37, vendidas: 16, gestao: {}, ...c }, lixo: { n: 18, pct: 17 }, passado: { n: 18, dias: 7, media: 11.6, sem3: -8.9, m1: 19.2, m2: 4.1, acerto: 28, ...x } }, veredito: { v: 'obs', motivos: [] } });
    assert.deepEqual([base(), base({ n: 14 }), base({ media: 9 }), base({ m2: -1 }), base({}, { usdDia: 9 }), base({}, { giro: 25 })].map(B.quase), [true, false, false, false, false, false], 'quase passou');
    const ds = await mkdtemp(path.join(os.tmpdir(), 'busca-quase-')), e1 = process.env.FARO_ESTADO; process.env.FARO_ESTADO = ds; await (await import('node:fs/promises')).writeFile(path.join(ds, 'busca-carteiras.json'), JSON.stringify({ vistas: { FycY: { at: T, v: 'obs' } }, linhas: [base(), { ...base({ media: 2 }), carteira: 'fraca' }] }));
    const seg = [], av = [], dp = { dx: async () => ({ monthly_remaining: 0, trades: [] }), sementes: [], historico: [], fora: new Set(), venc: () => ({ moedas: {}, c: {} }), guardarTop: () => {}, buscarPools: async () => null, seguir: async (w) => { seg.push(w); return true; }, avisar: async (x) => av.push(x.titulo) };
    await B.passada(dp, T + 1000); await B.passada(dp, T + 2000); assert.deepEqual(seg, ['FycY'], 'quem quase passou entra em teste uma vez só, mesmo sem cota'); assert.equal(av.length, 1); if (e1 === undefined) delete process.env.FARO_ESTADO; else process.env.FARO_ESTADO = e1; }
  { // 28/12: pouco lixo e dobra
    const li = (c = {}, lixo = { n: 8, pct: 13 }, dobra) => ({ veredito: { v: 'obs' }, hist: { crit: { dias: 10, giro: 8.8, vendidas: 23, ganhou: 18, holdMin: 901, nuncaVendeu: 1, usdDia: 3, gestao: { media: 6.7 }, ...c }, lixo, dobra } });
    assert.deepEqual([li(), li({ dias: 8 }), li({ ganhou: 12 }), li({ nuncaVendeu: 9 }), li({ gestao: { media: -3 } }), li({ giro: 40 }), li({}, { n: 8, pct: 20 }), li({ ganhou: 5 }, { n: 20, pct: 30 }, { n: 27, sim: 12, pct: 44, media: 24.8 }), li({ ganhou: 5 }, { n: 20, pct: 41 }, { n: 27, sim: 12, pct: 44, media: 24.8 }), li({ ganhou: 5 }, { n: 20, pct: 30 }, { n: 27, sim: 8, pct: 30, media: 2 })].map(B.perfil), ['limpa', null, null, null, null, null, null, 'dobra', null, null], 'perfis');
    const Pd = await import('./passado.mjs'), t0 = 1.7e12, vv = (f) => f.map((c, i) => [t0 / 1000 + i * 60, i ? f[i - 1] : c, Math.max(c, i ? f[i - 1] : c), Math.min(c, i ? f[i - 1] : c), c]);
    assert.deepEqual([Pd.dobrar(vv([1, 1, 0.5, 3]), t0), Pd.dobrar(vv([1, 1, 1.5, 0.6]), t0)], [96.5, -43.5], 'sem stop, vende quando dobra, ganho para em 100%');
    assert.deepEqual(Pd.resumirDobra([96.5, -43.5, 96.5]), { n: 3, sim: 2, pct: 67, media: 49.8 });
    assert.equal(B.montarFila({ E: { vistas: { X: { at: T, v: 'obs' }, Y: { at: T, v: 'obs' } }, linhas: [{ carteira: 'X', hist: { passado: { n: 9 } } }, { carteira: 'Y', hist: { passado: { n: 9 }, dobra: { n: 9 } } }] }, venc: { c: {}, moedas: {} }, agora: T }).map((x) => x.w).join(), 'X', 'medida sem a conta do dobrar volta para a fila'); }
  { // 28/12: resgate das recusadas só porque o lucro veio de uma moeda
    const cr = (c = {}) => ({ dias: 10, janela: 14, completo: true, giro: 8, maxCompras: 2, maxOps: 4, rajada: 0, holdMin: 90, realSol: 5, abertoSol: 0, nuncaVendeu: 1, semPreco: 0, usdDia: 20, pesoMelhor: 1.4, vendidas: 20, ganhou: 8, gestao: { media: 9, semMelhor: 2 }, ...c }), l = (c, lixo, dobra) => ({ hist: { crit: cr(c), lixo, dobra, passado: { n: 18, dias: 7, media: -9, sem3: -20, m1: 1, m2: -9 } } }), v = (...x) => B.julgar(l(...x)).v, D = { n: 18, sim: 8, pct: 44, media: 20 };
    assert.deepEqual([v({}, { n: 18, pct: 20 }, D), v({}, { n: 18, pct: 20 }, { ...D, pct: 30 }), v({}, { n: 18, pct: 40 }, D), v({ giro: 40 }, { n: 18, pct: 20 }, D), v({ usdDia: -5 }, { n: 18, pct: 20 }, D)], ['obs', 'nao', 'nao', 'nao', 'nao'], 'só volta quem dobra e não tem outro motivo');
    assert.deepEqual([v({ ganhou: 14 }, { n: 9, pct: 10 }), v({ ganhou: 14, gestao: { media: 9, semMelhor: -1 } }, { n: 9, pct: 10 }), v({ pesoMelhor: 0.4 }, { n: 18, pct: 20 }, D)], ['obs', 'nao', 'nao'], 'pouco lixo precisa lucrar sem a melhor moeda');
    { const Ac = await import('./achar.mjs'); let k = 0; assert.equal(await Ac.comPaciencia(async () => { if (++k < 3) throw Object.assign(new Error('x'), { rateLimited: true }); return 7; }, 1)(), 7, 'espera a pausa dos gráficos'); await assert.rejects(Ac.comPaciencia(async () => { k++; throw new Error('y'); }, 1)()); assert.equal(k, 4); }
    const M = 'o lucro veio de uma moeda só', E = { vistas: { R1: { at: T, v: 'nao', m: M }, R2: { at: T, v: 'nao', m: M, r: 1 }, R3: { at: T, v: 'nao', m: 'gira demais' } }, linhas: [] }, ve = { c: {}, moedas: {} };
    assert.deepEqual(B.montarFila({ E, venc: ve, agora: T }).map((x) => `${x.w}:${x.de}`), ['R1:resgate'], 'cada recusada volta uma vez só');
    const ds = await mkdtemp(path.join(os.tmpdir(), 'busca-res-')), e1 = process.env.FARO_ESTADO; process.env.FARO_ESTADO = ds; await (await import('node:fs/promises')).writeFile(path.join(ds, 'busca-carteiras.json'), JSON.stringify(E));
    const seg = [], dp = { dx: async (r) => (/credits/.test(r) ? { monthly_remaining: 9000 } : { trades: [{ signature: 's', mint: 'M', is_buy: true, sol_amount: 1, token_amount: 1, timestamp: T - 1000 }] }), medir: async () => ({ at: T, ...l({}, { n: 18, pct: 20 }, D).hist }), sementes: [], historico: [], fora: new Set(), venc: () => ve, guardarTop: () => {}, buscarPools: async () => null, seguir: async (w) => { seg.push(w); return true; } };
    const j1 = await B.passada(dp, T + 1000), j2 = await B.passada(dp, T + 2000); assert.deepEqual([seg, j1.linhas.map((x) => [x.carteira, x.veredito.v, x.perfil, x.de]), j2.linhas.length, j2.hoje.n], [['R1'], [['R1', 'obs', 'dobra', 'resgate']], 1, 1], 'resgatada entra em teste e não é medida de novo'); if (e1 === undefined) delete process.env.FARO_ESTADO; else process.env.FARO_ESTADO = e1; }
  { // 28/12: histórico pelo Solana Tracker, no formato do Dexploit
    const SOLM = 'So11111111111111111111111111111111111111112', tr = (o) => ({ tx: 't1', token: 'M1', type: 'buy', amount: 100, volumeSol: 1, volumeUsd: 60, time: T - 5000, ...o }), rotas = [];
    const st = async (r) => { rotas.push(r); return /cursor=/.test(r) ? { trades: [tr({ tx: 't0', time: T - 9000 })], hasNextPage: false } : { trades: [tr({ tx: 't2', type: 'sell', amount: 150, volumeSol: 3, volumeUsd: 180, time: T - 1000 }), tr({}), tr({ amount: 50, volumeSol: 0.5, volumeUsd: 30 }), tr({ token: SOLM, type: 'sell' })], hasNextPage: true, nextCursor: 'a+b' }; };
    const f = B.comoDexploit(st, T), j = await f('/wallets/W1/trades?limit=100'), p = await f('/wallets/W1/pnl/basic'); assert.equal(rotas.length, 1, 'uma consulta serve para as duas leituras');
    assert.deepEqual(j.trades.map((t) => [t.mint, t.is_buy, t.sol_amount, t.token_amount]), [['M1', false, 3, 150], ['M1', true, 1.5, 150]]); assert.deepEqual([p.realized_usd, p.sell_count], [90, 1]);
    assert.equal((await f(`/wallets/W1/trades?limit=100&before=${j.next_before}`)).trades.length, 1); assert.match(rotas[1], /cursor=a%2Bb/); await assert.rejects(B.comoDexploit(async () => ({ trades: [{ token: 'M', type: 'x' }] }), T)('/wallets/W1/trades?limit=100'), /formato/);
    // sem cota no Dexploit a fila anda pelo Solana Tracker; quando ele recusa, pausa 6 h
    const ds = await mkdtemp(path.join(os.tmpdir(), 'busca-st-')), e1 = process.env.FARO_ESTADO; process.env.FARO_ESTADO = ds; let nst = 0, nega = false; const dp = { dx: async () => ({ monthly_remaining: 0 }), st: async () => { nst++; if (nega) throw new Error('HTTP 429 no Solana Tracker'); return { trades: [], hasNextPage: false }; }, sementes: ['A1', 'A2'], historico: [], fora: new Set(), venc: () => ({ moedas: {}, c: {} }), guardarTop: () => {}, buscarPools: async () => null };
    const J1 = await B.passada(dp, T); assert.deepEqual([nst, J1.medidas, J1.st.n, J1.semCota], [2, 2, 2, false]); nega = true; const J2 = await B.passada({ ...dp, sementes: ['A3', 'A4'] }, T + 1000); assert.deepEqual([nst, J2.st.parado, J2.semCota, J2.medidas], [3, true, true, 2], 'recusou: para e não marca a carteira como medida'); if (e1 === undefined) delete process.env.FARO_ESTADO; else process.env.FARO_ESTADO = e1; }
  { const u = [], ds = await mkdtemp(path.join(os.tmpdir(), 'busca-ped-')), e1 = process.env.FARO_ESTADO; process.env.FARO_ESTADO = ds; const dp = { dx: async (r) => { u.push(r); return /credits/.test(r) ? { monthly_remaining: 9000 } : { traders: [{ wallet: 'n' }], trades: [] }; }, moedas: ['MintPedida'], sementes: [], historico: [], fora: new Set(), venc: () => ({ moedas: {}, c: {} }), guardarTop: () => {}, buscarPools: async () => null };
    await B.passada(dp); await B.passada(dp); assert.equal(u.filter((r) => /MintPedida/.test(r)).length, 1, 'moeda pedida é lida uma vez só'); if (e1 === undefined) delete process.env.FARO_ESTADO; else process.env.FARO_ESTADO = e1; }
  // passada inteira
  const env0 = { a: process.env.FARO_ESTADO, b: process.env.FARO_BUSCA }, d = await mkdtemp(path.join(os.tmpdir(), 'busca-')); process.env.FARO_ESTADO = d; process.env.FARO_BUSCA = path.join(d, 'saida.json');
  const M = 'So1viva1111111111111111111111111111111pump'.replace(/[0OIl]/g, 'x'), pool = (o) => ({ attributes: { name: 'VIVA / SOL', pool_created_at: new Date(T - 9 * DD).toISOString(), reserve_in_usd: '90000', volume_usd: { h24: '500000' }, fdv_usd: '900000', price_change_percentage: { h24: '40' }, ...o }, relationships: { base_token: { data: { id: `solana_${M}` } } } });
  assert.deepEqual([B.escolherVivas([pool({}), pool({})], {}, T).length, B.escolherVivas([pool({ pool_created_at: new Date(T - DD).toISOString() })], {}, T).length, B.escolherVivas([pool({ reserve_in_usd: '900' })], {}, T).length], [1, 0, 0]);
  const crit = { dias: 9, completo: true, giro: 8, maxCompras: 3, maxOps: 8, rajada: 0, holdMin: 30, realSol: 20, usdDia: 60, pesoMelhor: 0.3, vendidas: 12, gestao: {} }, bom = (m) => ({ at: T, crit, lixo: { n: 12, pct: 10 }, passado: { n: 20, dias: 8, media: m, sem3: 4, m1: 9, m2: 8, acerto: 55 } });
  await (await import('node:fs/promises')).writeFile(path.join(d, 'busca.json'), '{"q":"x"}'); // arquivo da busca do painel, na mesma pasta
  // moedas da Simulação: +1.000% desde o nascimento, sem morte, e vivas hoje
  { const { gzipSync } = await import('node:zlib'), { mkdir, writeFile: wf } = await import('node:fs/promises'), da = path.join(d, 'sim-arquivo'); await mkdir(da); const mt = (c) => c.repeat(40), li = (c, v) => JSON.stringify({ mint: mt(c), symbol: c, vida: { topoPctNasc: 1500, morteAt: null, nascPx: 1, ...v } });
    await wf(path.join(da, '2026-12-20.jsonl.gz'), Buffer.concat([gzipSync(`${li('A', {})}\n${li('B', { topoPctNasc: 900 })}\n`), gzipSync(`${li('C', { morteAt: 5 })}\n${li('D', {})}\n{quebrada\n${li('E', {})}\n${li('F', {})}\n`)])); await wf(path.join(da, '2026-11-01.jsonl.gz'), gzipSync(`${li('G', {})}\n`));
    const S1 = B.subiramNaSim(da, { moedas: { [mt('F')]: {} } }, T); assert.deepEqual(S1.map((x) => x.nome), ['A', 'D', 'E'], 'sem as que morreram, subiram pouco, já lidas ou antigas');
    const V1 = await B.aindaVivas(S1, async () => ({ [mt('A')]: { px: 4, liq: 20000, vol: 9000, mcap: 5 }, [mt('D')]: { px: 2, liq: 20000, vol: 9000, mcap: 9 }, [mt('E')]: { px: 30, liq: 20000, vol: 9000, mcap: 99 } })); assert.deepEqual(V1.map((x) => x.nome), ['E', 'A'], 'a que voltou para perto do nascimento não conta como viva');
    const u = [], ds = await mkdtemp(path.join(os.tmpdir(), 'busca-sim-')), e1 = process.env.FARO_ESTADO; process.env.FARO_ESTADO = ds; const rs = await B.passada({ dx: async (r) => { u.push(r); return /credits/.test(r) ? { monthly_remaining: 3400 } : { traders: [{ wallet: 'n' }], trades: [] }; }, sementes: [], historico: [], fora: new Set(), venc: () => ({ moedas: {}, c: { wsim: { [mt('E')]: [1, 5] } } }), guardarTop: () => {}, buscarPools: async () => null, subiram: () => S1, precos: async () => ({ [mt('E')]: { px: 30, liq: 20000, vol: 9000, mcap: 99 } }) }, T);
    assert.deepEqual([rs.sim1000.subiram, rs.sim1000.vivas, rs.sim1000.lidas, rs.medidas, u.length], [3, 1, 1, 1, 3]); process.env.FARO_ESTADO = e1; await rm(ds, { recursive: true, force: true }); }
  // ranking do Solana Tracker: filtra robô, giro e poucos dias, guarda a página e entra na fila uma vez por dia
  { const W = (c) => c.repeat(40), t = (c, o = {}) => ({ wallet: W(c), period: { tradingDays: 12, realized: 900 }, counts: { trades: 120 }, identity: null, ...o });
    assert.deepEqual(B.lerRanking([t('A'), t('B', { counts: { trades: 900 } }), t('C', { identity: { bot: { x: 1 } } }), t('D', { period: { tradingDays: 3, realized: 9 } }), t('E', { counts: null }), t('F', { period: { tradingDays: 12, realized: null } }), t('0')]).map((x) => x.w[0]), ['A', 'E']);
    const E1 = { vistas: { [W('G')]: { at: T } }, moedas: {} }, u = []; const r = await B.puxarRanking(E1, async (rota) => { u.push(rota); if (/sort=trades/.test(rota)) throw new Error('HTTP 500 no Solana Tracker'); return { traders: [t('A'), t('G'), t('H')], pagination: { hasMore: true, nextCursor: 'p=2' } }; }, T); assert.deepEqual([r.lidas, r.novas, u.length, E1.rank.cur.const90, E1.rank.cur.roi], [6, 2, 3, 'p=2', undefined]);
    await B.puxarRanking(E1, async (rota) => { u.push(rota); throw new Error('HTTP 403 no Solana Tracker'); }, T); assert.equal(u.length, 4, 'sem acesso para na primeira'); assert.match(u[0], /minWinRate=60/); { const E2 = { vistas: {}, moedas: {} }, v = []; const f = async (r) => { v.push(r); return { traders: [], pagination: { hasMore: false } }; }; await B.puxarRanking(E2, f, T); await B.puxarRanking(E2, f, T + 1); assert.deepEqual([v.length, /minWinRate=35/.test(v[2]), /minWinRate=35/.test(v[3])], [6, false, true], 'acabou o recorte novo, volta ao antigo'); const E3 = { vistas: {}, moedas: {} }; await B.puxarRanking(E3, async () => { throw new Error('HTTP 400 no Solana Tracker'); }, T); assert.equal(Object.keys(E3.rank.fim).length, 3, 'recorte recusado não trava a fila'); }
    assert.deepEqual(B.montarFila({ E: E1, venc: { moedas: {}, c: {} }, agora: T }).map((x) => x.de), ['ranking', 'ranking']);
    const ds = await mkdtemp(path.join(os.tmpdir(), 'busca-rank-')), e1 = process.env.FARO_ESTADO; process.env.FARO_ESTADO = ds; let nr = 0; const dp = { dx: async (r) => (/credits/.test(r) ? { monthly_remaining: 3400 } : { trades: [] }), sementes: [], historico: [], fora: new Set([W('H')]), venc: () => ({ moedas: {}, c: {} }), guardarTop: () => {}, buscarPools: async () => null, ranking: async () => { nr++; return { traders: [t('A'), t('H')], pagination: { hasMore: false } }; } };
    const a1 = await B.passada(dp, T), a2 = await B.passada(dp, T + 3600000); assert.deepEqual([a1.medidas, a1.ranking.novas, nr, a2.medidas], [1, 2, 3, 1], 'seguida não é medida e o ranking é lido uma vez por dia'); process.env.FARO_ESTADO = e1; await rm(ds, { recursive: true, force: true }); }
  const seguiu = [], push = []; let ch = 0, top = 0; const dep = { sementes: ['sem', 'gem', 'mal'], historico: hist, fora: new Set(['seg']), venc: () => venc, guardarTop: () => { top++; }, buscarPools: async () => [pool({})], log: () => {}, avisar: async (x) => push.push(x.titulo), seguir: async (w) => { seguiu.push(w); return true; },
    dx: async (r) => { ch++; return /credits/.test(r) ? { monthly_remaining: 3400 } : /traders/.test(r) ? { traders: [{ wallet: 'n' }] } : { trades: /rep/.test(r) ? tr(50, 50, 30) : tr(10, 2, 60) }; }, medir: async (dx, w) => { await dx(`/wallets/${w}/trades?limit=100`); return w === 'mal' ? { ...bom(-9), passado: { ...bom(-9).passado, m1: -9 } } : w === 'ant' ? { ...bom(2) } : bom(12); } };
  const r1 = await B.passada(dep, T); assert.deepEqual([r1.sim, r1.obs, r1.medidas, top, r1.fila], [2, 1, 5, 1, 0]); assert.deepEqual(seguiu, ['sem'], 'gêmeas (mesmo resultado) não entram duas vezes'); assert.equal(push.length, 1); assert.equal(ch, 7, 'a triagem não é lida duas vezes');
  assert.deepEqual(r1.linhas.map((l) => l.veredito.v), ['sim', 'sim', 'obs']); assert.ok(r1.motivos.some(([m]) => /gira demais/.test(m))); const r2 = await B.passada(dep, T + 3600000); assert.deepEqual([r2.hoje.n, ch, top], [5, 8, 1], 'não mede de novo e não busca moedas duas vezes no dia'); assert.equal(JSON.parse(await rf(process.env.FARO_BUSCA, 'utf8')).linhas.length, 3);
  assert.equal(await rf(path.join(d, 'busca.json'), 'utf8'), '{"q":"x"}', 'não mexe no arquivo da busca do painel');
  for (const [k, v] of [['FARO_ESTADO', env0.a], ['FARO_BUSCA', env0.b]]) if (v == null) delete process.env[k]; else process.env[k] = v; await rm(d, { recursive: true, force: true });
  console.log('Teste da busca automática: ok');
}

// 24/12 (Kerah): teste da H9ku só medindo: nada de aviso, painel, ranking ou candidatas
{
  const V = await import('./vigias.mjs'), S = await import('./sim-vida.mjs'), P = S.PISTAS[0], T = Date.parse('2026-12-24T15:00:00Z'), MN = 60000, SOLM = 1e9;
  const g = { id: P.id, nome: 'Teste', medir: true, regra: 'primeira', carteiras: [{ endereco: P.carteira, nome: 'H9ku' }] }, E = { pausa: 0 }, L = ['s0']; let dev = { Bpump: 'bloqueada', Cpump: 'desconhecido' };
  const tx = (mint) => ({ blockTime: T / 1000, transaction: { message: { accountKeys: [{ pubkey: P.carteira }] } }, meta: { err: null, fee: 0, preBalances: [5 * SOLM], postBalances: [4 * SOLM], preTokenBalances: [], postTokenBalances: [{ owner: P.carteira, mint, uiTokenAmount: { uiAmount: 100 } }] } });
  const op = (agora) => ({ agora, chamar: async (m, p) => { if (m === 'getTransaction') return tx(p[0]); const i = L.indexOf(p[1].until); return (i < 0 ? L : L.slice(0, i)).map((s) => ({ signature: s, blockTime: T / 1000 })); }, precos: async () => ({}), avisar: async () => assert.fail('não pode avisar'), checar: async (x) => ({ estado: dev[x.mint] || 'ok' }) });
  const cf = { grupos: [g] }; await V.volta(cf, E, op(T)); L.unshift('Apump', 'Bpump', 'Cpump', 'Dbonk'); await V.volta(cf, E, op(T + MN));
  assert.deepEqual(E.medir[P.id].map((x) => x.mint), ['Apump'], 'dev na lista negra fica fora, dev sem leitura espera, sem market cap fica fora'); dev = {}; await V.volta(cf, E, op(T + 3 * MN)); assert.deepEqual(E.medir[P.id].map((x) => x.mint), ['Apump', 'Cpump']);
  assert.deepEqual([V.paraPainel(cf, E, T).grupos.length, V.paraPainel(cf, E, T).avisos.length], [0, 0]);
  await V.medirSo(g, E, [{ w: P.carteira, mint: 'Vpump', sol: 1, at: T + 4 * MN }], T + 4 * MN, { precos: async () => ({ Vpump: { criada: T - 90 * MN } }), checar: async () => ({ estado: 'ok' }), historico: async () => ({ morta: true }) }); assert.equal(E.medir[P.id].length, 2, 'moeda velha que despencou no lançamento fica fora');
  const db = { moedas: {}, pistas: { [P.id]: { desde: T - MN, c: {} } } }; assert.equal(S.entrarPista(db, E.medir, T + 5 * MN), 2); assert.equal(S.entrarPista(db, E.medir, T + 6 * MN), 0); assert.deepEqual(Object.keys(db.moedas), []);
  const velas = (px) => Array.from({ length: 90 }, (_, i) => { const p = i < 10 ? px : px * 2; return [T / 1000 + (i - 2) * 60, p, p, p, p, 1]; }), X = db.pistaMoedas, ag = T + 80 * MN;
  for (const [k, px] of [['Apump', 2e-5], ['Cpump', 9e-5]]) { X[k].velas = velas(px); X[k].an = S.analisarMoeda(X[k], new Map(), ag); }
  const r = S.anotarPistas(db, ag)[0]; assert.deepEqual([r.n, r.media], [1, 96.5], 'só conta a de US$ 15 a 50 mil'); S.limparPista(db, ag); assert.deepEqual(Object.keys(X), ['Apump']); X.Apump.fim = { at: ag }; S.limparPista(db, ag);
  assert.deepEqual([Object.keys(X).length, S.anotarPistas(db, ag)[0].n, S.entrarPista(db, E.medir, T + 7 * MN)], [0, 1, 0], 'sai da área e continua contada, sem entrar de novo');
  db.pistas[P.id].c = Object.fromEntries(Array.from({ length: P.alvo }, (_, i) => [`m${i}`, [T, 1]])); assert.equal(S.entrarPista(db, { [P.id]: [{ w: P.carteira, mint: 'Npump', at: T }] }, T), 0, 'chegou no alvo, para');
  console.log('Teste da medição da H9ku: ok');
}

// 23/12 (Kerah): vigias do grupo BANTHROPIC e da ECHO/MiaoMiao, só aviso
{
  const V = await import('./vigias.mjs'), MN = 60000, T = Date.parse('2026-12-23T15:00:00Z'), c = (w, mint, at, sol = 1) => ({ w, nome: w, mint, sol, usd: null, at });
  const J = { id: 'j', nome: 'Grupo', regra: 'juntas', min: 2, janelaMin: 60, carteiras: [{ endereco: 'A' }, { endereco: 'B' }] }, P1 = { id: 'p', nome: 'Eco', regra: 'primeira', carteiras: [{ endereco: 'A' }] }, E = { grupos: {} };
  assert.equal(V.decidir(J, E, [c('A', 'x', T), c('A', 'x', T + MN)], T + MN).length, 0, 'a mesma carteira duas vezes não é grupo');
  assert.equal(V.decidir(J, E, [c('B', 'x', T + 30 * MN)], T + 30 * MN)[0].quem.length, 2); assert.equal(V.decidir(J, E, [c('C', 'x', T + 31 * MN)], T + 31 * MN).length, 0, 'uma vez por moeda');
  assert.equal(V.decidir(J, E, [c('A', 'y', T)], T).length + V.decidir(J, E, [c('B', 'y', T + 61 * MN)], T + 61 * MN).length, 0, 'fora dos 60 min não avisa'); assert.equal(V.decidir(J, E, [c('A', 'y', T + 70 * MN)], T + 70 * MN).length, 1, 'recompra perto da outra conta');
  assert.deepEqual([V.decidir(P1, E, [c('A', 'x', T, 0.01)], T).length, V.decidir(P1, E, [c('A', 'x', T)], T).length, V.decidir(P1, E, [c('A', 'x', T)], T).length, V.decidir(P1, E, [c('A', 'z', T - 20 * MN)], T).length], [0, 1, 0, 0], 'poeira, 1ª compra, repetida e compra velha');
  const a = { g: 'j', at: T, px: 1 }; V.acompanhar(a, { px: 3 }, T + 20 * MN); V.acompanhar(a, { px: 0.5 }, T + 61 * MN); V.acompanhar(a, { px: 0.1 }, T + 1441 * MN); assert.deepEqual([a.pico, a.picoMin, a.h1, a.h24, !!a.fim], [200, 20, -50, -90, true]); const r = V.resumo(J, [a]); assert.deepEqual([r.n, r.pico, r.h1, r.noLucro1h], [1, 200, -50, 0]);
  // volta inteira com blockchain de mentira: a primeira leitura só marca; falha de leitura não perde a compra
  const SOLM = 1e9, tx = (dono, mint) => ({ blockTime: T / 1000, transaction: { message: { accountKeys: [{ pubkey: dono }] } }, meta: { err: null, fee: 0, preBalances: [5 * SOLM], postBalances: [4 * SOLM], preTokenBalances: [], postTokenBalances: [{ owner: dono, mint, uiTokenAmount: { uiAmount: 100 } }] } });
  const S = { A: ['a0'], B: ['b0'] }, X = { a1: tx('A', 'MOEDA'), b1: tx('B', 'MOEDA') }; let falha = false; const av = [], E2 = { pausa: 0 };
  const chamar = async (m, p) => { if (m === 'getTransaction') { if (falha) throw new Error('429'); return X[p[0]]; } const l = S[p[0]], i = l.indexOf(p[1].until); return (i < 0 ? l : l.slice(0, i)).map((s) => ({ signature: s, blockTime: T / 1000 })); };
  const op = (agora) => ({ agora, chamar, precos: async (ms) => Object.fromEntries(ms.map((m) => [m, { sym: 'MOE', px: 1, mcap: 9000, criada: T - 5 * MN }])), avisar: async (x) => av.push(x), checar: async () => ({ estado: 'bloqueada' }) }), cf = { grupos: [{ ...J, carteiras: [{ endereco: 'A', nome: 'A' }, { endereco: 'B', nome: 'B' }] }] };
  await V.volta(cf, E2, op(T)); S.A.unshift('a1'); S.B.unshift('b1'); falha = true; await V.volta(cf, E2, op(T + 2 * MN)); assert.equal(av.length, 0); falha = false; await V.volta(cf, E2, op(T + 4 * MN));
  assert.equal(av.length, 1); assert.ok(/2 carteiras do grupo/.test(av[0].texto) && /LISTA NEGRA/.test(av[0].texto)); await V.volta(cf, E2, op(T + 6 * MN)); assert.equal(av.length, 1); const pp = V.paraPainel(cf, E2, T); assert.deepEqual([pp.avisos.length, pp.grupos[0].saude.ok], [1, 2]);
  // barra leve da ECHO: mcap abaixo do piso, dev na lista negra e moeda sem market cap ficam fora, sem voltar depois
  const mc = { BAIXA: 4999, BOA: 5000, NEGRA: 90000, NOVA: null, SUMIDA: null }, av3 = [], E3 = { pausa: 0 }, L3 = ['s0'], cE = { grupos: [{ ...P1, mcapMin: 5000, barraDev: true, carteiras: [{ endereco: 'A', nome: 'A' }] }] };
  const ch3 = async (m, p) => { if (m === 'getTransaction') return tx('A', p[0]); const i = L3.indexOf(p[1].until); return (i < 0 ? L3 : L3.slice(0, i)).map((s) => ({ signature: s, blockTime: T / 1000 })); };
  const op3 = (agora) => ({ agora, chamar: ch3, precos: async (ms) => Object.fromEntries(ms.filter((m) => mc[m]).map((m) => [m, { sym: m, px: 1, mcap: mc[m], criada: T - 5 * MN }])), avisar: async (x) => av3.push(x), checar: async (x) => { assert.equal(x.resolver, true); return { estado: x.mint === 'NEGRA' ? 'bloqueada' : 'ok' }; } });
  await V.volta(cE, E3, op3(T)); L3.unshift(...Object.keys(mc)); await V.volta(cE, E3, op3(T + 1 * MN)); assert.deepEqual(av3.map((x) => x.mint), ['BOA']); assert.match(av3[0].titulo, /^🆕/);
  mc.BAIXA = 80000; mc.NOVA = 7000; await V.volta(cE, E3, op3(T + 2 * MN)); assert.deepEqual(av3.map((x) => x.mint), ['BOA', 'NOVA'], 'a barrada não volta; a que esperava o market cap avisa');
  await V.volta(cE, E3, op3(T + 5 * MN)); mc.SUMIDA = 9000; await V.volta(cE, E3, op3(T + 7 * MN)); assert.equal(av3.length, 2); assert.equal(V.paraPainel(cE, E3, T).grupos[0].barrados, 3);
  // vale esperar o dev? procura depois do aviso e compara as turmas
  const nv = (o) => ({ g: 'p', at: T, mint: 'M', sym: 'MM', px: 1, semDev: true, agora: 50, ...o }), D3 = { avisos: [nv({}), nv({ mint: 'N' }), nv({ mint: 'Q' }), nv({ mint: 'Z', at: T - 61 * MN })] }, rs = { M: { estado: 'ok' }, N: { estado: 'bloqueada', motivo: 'dev de moeda que nasceu e morreu (OUTRA)' }, Q: { estado: 'bloqueada', motivo: 'dev de moeda que nasceu e morreu (MM)' } };
  await V.procurarDev(D3, T + 30000, async () => assert.fail('cedo demais')); await V.procurarDev(D3, T + 4 * MN, async (x) => rs[x.mint]); assert.deepEqual(D3.avisos.map((a) => a.dev), ['ok', 'negra', 'ok', 'nunca'], 'dev banido por causa desta moeda não contava na hora'); assert.deepEqual([D3.avisos[0].devMin, D3.avisos[0].devPct], [4, 50]);
  const tur = (n, o) => Array.from({ length: n }, () => nv(o)), gB = { ...P1, barraDev: true }; assert.equal(V.compararDev(J, []), null);
  let cp = V.compararDev(gB, [...tur(20, { h1: -40, dev: 'ok', devMin: 4, devPct: -50 }), ...tur(3, { h1: -90, dev: 'negra' }), ...tur(5, { h1: 10, semDev: undefined })]); assert.deepEqual([cp.v, cp.com.n, cp.sem.n, cp.esperar.h1, cp.negra], ['esperar', 5, 23, 20, 3]);
  cp = V.compararDev(gB, tur(20, { h1: 20, dev: 'ok', devMin: 4, devPct: 100 })); assert.deepEqual([cp.v, cp.esperar.h1], ['na hora', -40], 'esperar custou a subida'); assert.equal(V.compararDev(gB, tur(19, { h1: 20, dev: 'ok', devMin: 4, devPct: 0 })).v, 'cedo');
  const cfgT = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../config.json', import.meta.url), 'utf8')), cfg = cfgT.vigias; assert.equal(cfgT.seguir.compraAuto.perfilValidado.carteiras, 'diamantes', 'dinheiro só nas 💎'); assert.deepEqual(cfg.grupos.filter((g) => !g.de).map((g) => new Set(g.carteiras.map((x) => x.endereco)).size), [4, 26, 3, 1, 18]); assert.deepEqual(cfg.grupos.filter((g) => !g.de).map((g) => [g.mcapMin || 0, !!g.barraDev, !!g.medir]), [[0, false, false], [0, false, false], [5000, true, false], [0, false, true], [0, false, false]], 'só a ECHO tem a barra leve');
  console.log('Teste das vigias: ok');
}

// 23/12 (Kerah): ⭐ possível cópia e 💎 boa de copiar
{
  const { mkdtemp, readFile: rf, writeFile: wf, mkdir: mk } = await import('node:fs/promises'); const { gzipSync } = await import('node:zlib'); const os = await import('node:os'), path = await import('node:path');
  const d = await mkdtemp(path.join(os.tmpdir(), 'faro-diam-')), env0 = { ...process.env }; Object.assign(process.env, { FARO_ESTADO: d, FARO_DIAMANTES: path.join(d, 'diamantes.json') });
  const G = await import('./diamante.mjs'), K = await import('./criterio.mjs'), DD = 86400000, T = Date.parse('2026-12-23T15:00:00Z');
  const cop = (n, dias, f) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}`, [T - DD * dias + Math.floor(i * dias / n) * DD + i, f(i)]])), boa = cop(40, 12, (i) => (i % 2 ? 30 : -10));
  assert.equal(G.provaCopia(boa).ok, true); assert.deepEqual([G.provaCopia(cop(29, 12, () => 9)).ok, G.provaCopia(cop(40, 5, () => 9)).ok, G.provaCopia(cop(40, 12, () => 4)).ok], [false, false, false], 'poucas cópias, poucos dias, média baixa');
  assert.match(G.provaCopia(cop(40, 12, (i) => (i < 3 ? 400 : -10))).ruim[0], /3 melhores/); assert.match(G.provaCopia(cop(40, 12, (i) => (i < 20 ? 40 : -5))).ruim[0], /metade/); assert.equal(G.provaCopia({}).ok, false);
  // gestão: ela lucra com recompra no fundo e venda aos poucos, mas a 1ª compra e a 1ª venda dão prejuízo
  const tr = (cs) => cs.map(([m, b, h, sol, tok]) => ({ mint: m, is_buy: b, timestamp: T - 5 * DD + h * 3600000, sol_amount: sol, token_amount: tok }));
  const dca = K.medir(tr(Array.from({ length: 9 }, (_, i) => [[`d${i}`, true, 0, 1, 100], [`d${i}`, true, 5, 1, 400], [`d${i}`, false, 9, 0.4, 50], [`d${i}`, false, 20, 9, 450]]).flat()), { agora: T, precos: {}, solUsd: 100 }); assert.ok(dca.realSol > 0); assert.equal(dca.gestao.media, -23.5); assert.equal(G.provaGestao(dca.gestao).ok, false); assert.match(G.provaGestao(dca.gestao).ruim[0], /vem da gestão/);
  const simples = K.medir(tr(Array.from({ length: 9 }, (_, i) => [[`s${i}`, true, 0, 1, 100], [`s${i}`, false, 9, 1.5, 100]]).flat()), { agora: T, precos: {}, solUsd: 100 }); assert.deepEqual([simples.gestao.n, simples.gestao.media], [9, 46.5]); assert.equal(G.provaGestao(simples.gestao).ok, true);
  assert.equal(K.medir(tr([['z', true, 0, 1, 100]]), { agora: T, precos: {}, solUsd: 100 }).gestao.media, -100, 'nunca vendeu e morreu conta como perda total');
  const crit = { dias: 9, completo: true, giro: 8, maxCompras: 3, maxOps: 8, rajada: 0, holdMin: 30, realSol: 20, usdDia: 60, pesoMelhor: 0.3, vendidas: 12, gestao: { n: 12, media: 20, semMelhor: 9 } }, med = (x = {}, o = {}) => ({ at: T - DD, crit: { ...crit, ...x }, lixo: { n: 12, pct: 10 }, ...o }), dec = (h, m, c) => G.decidir(h, m, c, T).icone;
  assert.deepEqual([dec('🧪', med(), boa), dec('🧪', med(), {}), dec('⭐', med({ usdDia: -4 }), boa), dec('💎', med({ gestao: { n: 12, media: -3, semMelhor: -9 } }), boa), dec('💎', med(), cop(40, 12, () => -2))], ['💎', '⭐', '🧪', '⭐', '⭐'], 'sobe e desce conforme as provas');
  assert.deepEqual([dec('⭐', null, boa), dec('🧪', null, boa), dec('💎', null, boa), dec('⭐', med({}, { lixo: null }), boa), dec('🧪', med({}, { lixo: null }), boa), dec('💎', med({}, { at: T - 15 * DD }), boa)], ['⭐', '🧪', '⭐', '⭐', '🧪', '⭐'], 'sem medida ninguém sobe, e 💎 não fica com dinheiro no escuro');
  { // 29/12: as cópias refeitas do passado contam para o 💎, com 3 ao vivo e 8 moedas fora da escolha dando lucro
  const pas = (nEsc, nAnt, gE, gA) => ({ desde: T, copias: Object.fromEntries([...Array.from({ length: nEsc }, (_, i) => [`e${i}`, [T - (1 + i % 12) * DD, gE(i)]]), ...Array.from({ length: nAnt }, (_, i) => [`a${i}`, [T - (16 + i % 12) * DD, gA(i)]])]) });
  const vv = (n, p) => Array.from({ length: n }, (_, i) => ({ mint: `v${i}`, at: T + (i + 1) * 3600000, pct: p, v: 2 })), liv = (o) => Object.fromEntries(o.map((x) => [x.mint, [x.at, x.pct - 3.5]]));
  const pr = (p, o) => { const j = G.juntarPassado(liv(o), p, T + DD); return G.provaCopia(j.c, { fora: j.fora, vivas: G.vivasDe(o) }); }, bom = (i) => (i % 2 ? 40 : -12);
  assert.deepEqual([pr(pas(13, 18, bom, bom), vv(0)).ok, pr(pas(13, 18, bom, bom), vv(2, 20)).ok, pr(pas(13, 18, bom, bom), vv(3, 20)).ok], [false, false, true], 'só com 3 ao vivo');
  assert.deepEqual(pr(pas(13, 18, bom, bom), vv(0)).falta, ['0 de 3 ao vivo']); assert.match(pr(pas(13, 18, bom, bom), vv(5, -10)).ruim[0], /ao vivo/, '5 ao vivo no prejuízo derruba');
  assert.match(pr(pas(30, 2, bom, bom), vv(3, 20)).falta[0], /5 de 8 moedas fora da escolha/); assert.match(pr(pas(28, 9, () => 40, () => -8), vv(3, -5)).ruim.join(), /fora da escolha/, 'boa só no período da escolha');
  const j = G.juntarPassado({ a0: [T - 16 * DD, 7] }, { desde: T, copias: { a0: [T - 16 * DD, 90], z: [T - 50 * DD, 90] } }, T); assert.deepEqual([j.c.a0[1], 'z' in j.c, j.fora], [7, false, { n: 1, media: 7 }], 'o livro manda e o velho sai');
  assert.deepEqual(G.vivasDe([{ mint: 'k', pct: 10, v: 2 }, { mint: 'k', pct: 90, v: 2 }, { mint: 'l', pct: 90 }, { mint: 'm', v: 2 }]), { n: 1, media: 6.5 }); assert.deepEqual(G.juntarPassado(null, null, T), { c: {}, fora: { n: 0, media: null } }); }
  // livro das cópias: só linha de 15 s encerrada, com custo; lê o arquivo uma vez
  const ln = (o) => ({ w: 'W1', e: '15s', at: T - DD, aberta: false, r: { junto: 20 }, ...o }); assert.equal(G.anotarCopias({ moedas: { a: { mint: 'a', an: { linhas: [ln({}), ln({ e: '1m', r: { junto: 99 } }), ln({ w: '_radar' })] } }, b: { mint: 'b', an: { linhas: [ln({ aberta: true })] } } } }, T), 1);
  assert.deepEqual(G.provaDobra({ a: [1, 5, 96.5], b: [1, 5, -43.5], c: [1, 5] }), { n: 2, sim: 1, pct: 50, media: 26.5 });
  const arqD = path.join(d, 'sim-arquivo'); await mk(arqD); await wf(path.join(arqD, '2026-12-20.jsonl.gz'), gzipSync([JSON.stringify({ mint: 'v', linhas: [ln({ at: T - 3 * DD, r: { junto: -15 } })] }), 'linha cortada'].join('\n')));
  assert.equal(G.semearCopias(arqD, T), 1); assert.equal(G.semearCopias(arqD, T), 0); const lv = JSON.parse(await rf(path.join(d, 'copias.json'), 'utf8')); assert.deepEqual([lv.c.W1.a[1], lv.c.W1.v[1], Object.keys(lv.c)], [16.5, -18.5, ['W1']]); assert.equal(G.anotarCopias({ moedas: {} }, T), 0); assert.ok(JSON.parse(await rf(path.join(d, 'copias.json'), 'utf8')).feitosSeca.length);
  // cópia ao vivo (prova.mjs) entra no livro: 1ª de cada moeda, com custo, sem trocar a da simulação
  await wf(path.join(d, 'prova.json'), JSON.stringify({ carteiras: { W1: { ops: [{ mint: 'a', at: T - DD, pct: 90, v: 2 }, { mint: 'p', at: T - DD, pct: 10, v: 2 }, { mint: 'p', at: T, pct: 50, v: 2 }, { mint: 'velha', at: T - DD, pct: 300 }] }, W2: { ops: [{ mint: 'q', at: T - 60 * DD, pct: 5, v: 2 }] } } }));
  assert.equal(G.somarProva(T), 1); assert.equal(G.somarProva(T), 0); const lp = JSON.parse(await rf(path.join(d, 'copias.json'), 'utf8')).c; assert.deepEqual([lp.W1.a[1], lp.W1.p[1], lp.W2], [16.5, 6.5, undefined]);
  // passada inteira: sobe para 💎 com aviso, desce com aviso, não mexe em 👀, 🎯 nem em nome sem ícone
  await wf(path.join(d, 'copias.json'), JSON.stringify({ c: { A: boa, B: boa } })); await wf(path.join(d, 'prova.json'), JSON.stringify({ carteiras: { A: { ops: [1, 2, 3].map((i) => ({ mint: `m${i}`, at: T - DD, pct: 20, v: 2 })) } } })); const nomes = [], av = [], seg = [['A', '🧪 AAAA (em prova)'], ['B', '💎 BBBB'], ['C', '👀 CCCC'], ['E', '🎯 EEEE (sniper)'], ['F', 'nnnL']].map(([endereco, apelido]) => ({ endereco, apelido })); let lidas = 0;
  const dep = { seguidas: seg, medirUma: async (w) => { lidas++; return w === 'A' ? med() : med({ usdDia: -9 }); }, renomear: async (e, a) => { nomes.push([e, a]); return true; }, avisar: async (x) => av.push(x.titulo), log: () => {} };
  await G.passada(dep, T); assert.deepEqual(nomes, [['A', '💎 AAAA'], ['B', '🧪 BBBB (em prova)']]); assert.equal(lidas, 2); assert.deepEqual(av, ['💎 Boa de copiar: AAAA', 'BBBB perdeu o 💎']); await G.passada(dep, T + 3600000); assert.equal(lidas, 2, 'não mede de novo antes de 7 dias');
  const pd = JSON.parse(await rf(path.join(d, 'diamantes.json'), 'utf8')); assert.deepEqual([pd.linhas.length, pd.linhas[0].icone], [2, '💎']);
  for (const k of ['FARO_ESTADO', 'FARO_DIAMANTES']) if (env0[k] == null) delete process.env[k]; else process.env[k] = env0[k];
  { // 27/12: o processo de verdade (não só as funções) precisa terminar e gravar o resultado, como roda no servidor
  const { spawnSync } = await import('node:child_process'), { mkdtempSync, writeFileSync: wfs, readFileSync: rfs } = await import('node:fs'), os = await import('node:os'), pt = await import('node:path');
  for (const arq of ['diamante.mjs', 'busca.mjs', 'achar.mjs']) {
    const d = mkdtempSync(pt.join(os.tmpdir(), 'cat-')); wfs(pt.join(d, 'carteiras-seguidas.json'), JSON.stringify({ carteiras: [{ endereco: '4P7j1zMQgP5pTwSPmzH9hngRc9UxYQv4dZcKDR56Q3mo', apelido: '⭐ 4P7j' }] }));
    const r = spawnSync(process.execPath, [new URL(arq, import.meta.url).pathname, 'rodar'], { env: { ...process.env, FARO_ESTADO: d, FARO_PUSH_DIR: d, FARO_DIAMANTES: pt.join(d, 'dia.json'), FARO_ACHAR: pt.join(d, 'achar.json'), FARO_ENV_FILE: pt.join(d, 'nada'), DEXPLOIT_KEY: '' }, timeout: 90000, encoding: 'utf8' });
    assert.equal(r.status, 0, `${arq} rodar saiu com ${r.status}: ${r.stderr?.slice(0, 200)}`);
    if (arq === 'diamante.mjs') assert.equal(JSON.parse(rfs(pt.join(d, 'dia.json'), 'utf8')).linhas[0].nome, '4P7j');
  }
}
console.log('Teste das categorias: ok');
}

// 23/12 (Kerah): dinheiro de verdade só nas 💎. Processo separado, com trader e internet de mentira
{
  const { mkdtemp, writeFile: wf } = await import('node:fs/promises'); const { spawnSync } = await import('node:child_process'); const os = await import('node:os'), path = await import('node:path');
  const roda = async (apelido, perfil, o = {}) => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'faro-copia-')), W = o.w || 'W'.repeat(43), M = 'M'.repeat(43); if (o.on != null) await wf(path.join(d, 'copia-kerah.json'), JSON.stringify({ on: o.on })); if (o.auto) await wf(path.join(d, 'seguir-auto.json'), JSON.stringify(o.auto));
    await wf(path.join(d, 'carteiras-seguidas.json'), JSON.stringify({ carteiras: [{ endereco: W, apelido, ligado: true }] })); await wf(path.join(d, 'perfil.json'), JSON.stringify({ name: perfil }));
    const js = `const SOL='So11111111111111111111111111111111111111112';
      globalThis.fetch=async(u)=>{u=String(u);const ok=(j)=>({ok:true,status:200,json:async()=>j,text:async()=>JSON.stringify(j)});
        if(/jup/.test(u))return ok(Object.fromEntries([SOL,'${M}'].map((m)=>[m,{usdPrice:m===SOL?100:0.1,price:m===SOL?100:0.1}])));
        if(/dexscreener/.test(u))return ok([{baseToken:{address:'${M}',symbol:'MOE'},quoteToken:{symbol:'SOL'},priceUsd:'0.1',txns:{m5:{buys:60,sells:20}},priceChange:{m5:5},marketCap:50000,liquidity:{usd:30000},pairCreatedAt:Date.now()-9e5}]);
        if(/rugcheck/.test(u))return ok({creator:'C'.repeat(43),creatorTokens:[],topHolders:[{owner:'H'.repeat(43),pct:6.2,uiAmount:1}]});
        return {ok:false,status:404,json:async()=>({}),text:async()=>''}};
      const {autoComprar}=await import(${JSON.stringify(new URL('./seguir-auto.mjs', import.meta.url).href)}); const {readFileSync}=await import('node:fs');
      const cfg=JSON.parse(readFileSync(${JSON.stringify(new URL('../config.json', import.meta.url).pathname)},'utf8')); let n=0,sol=null,tx=null; const logs=[];
      await autoComprar({novas:[{carteira:'${W}',apelido:'x',mint:'${M}',symbol:'MOE',sol:1,tokens:1000,at:Date.now()-5000}],vendas:${JSON.stringify(o.vendas || [])},cfg,trader:{comprar:async(m,t,x)=>{n++;sol=cfg.compra.solPorCompra;tx=x;return{ok:true,sig:'s',sol:0.01}},saldoSol:async()=>5,moedasNaCarteira:async()=>new Set(${JSON.stringify(o.tem || [])})},log:(s)=>logs.push(s),avisar:async()=>{},saldoDe:async()=>1000});
      let A={};try{A=JSON.parse(readFileSync(${JSON.stringify(path.join(d, 'seguir-auto.json'))},'utf8'))}catch{} let pn=null;try{pn=JSON.parse(readFileSync(${JSON.stringify(path.join(d, 'ck.json'))},'utf8'))}catch{} console.log('RES'+JSON.stringify({n,logs,sol,tx,A,pn})); process.exit(0)`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', js], { env: { ...process.env, FARO_PUSH_DIR: d, FARO_ESTADO: d, FARO_COPIA_KERAH: path.join(d, 'ck.json'), FARO_WALLET: '', FARO_TESTE_SOLD: JSON.stringify(o.sold || {}) }, encoding: 'utf8', timeout: 60000 }); const t = /RES(.*)/.exec(r.stdout || ''); assert.ok(t, r.stderr); return JSON.parse(t[1]);
  };
  const dm = await roda('💎 AAAA', 'copia'), es = await roda('⭐ AAAA', 'copia'), ou = await roda('💎 AAAA', 'segurar');
  assert.equal(dm.n, 1, `💎 no perfil Cópia compra: ${dm.logs.join(' | ')}`); assert.equal(es.n, 0, '⭐ não gasta dinheiro'); assert.match(es.logs.join(), /nenhuma carteira 💎 ainda/); assert.equal(ou.n, 0, 'em outro perfil não copia');
  { // 01/01 17:07 (Kerah): copiar a 7eJ9 dentro do perfil Kerah, sem desligar o resto
    const E9 = '7eJ9nAozn8RjDrxoLyTt8Fw6F9hdt895Z5HJMP55u9yp', M = 'M'.repeat(43), ok = (i, x = {}) => ({ ok: true, perfilValidado: true, kerah: true, mint: `X${i}`, symbol: `X${i}`, carteiraEnd: E9, at: Date.now() - 3600000, usd: 1, sol: 0.01, fim: 1, r: 10, ...x });
    const a = await roda('💎 7eJ9', 'jeito', { w: E9, on: true }); assert.deepEqual([a.n, a.sol, a.tx, a.A.compras[0].kerah, a.A.compras[0].usd], [1, 0.01, { taxaMax: 500000 }, true, 1], a.logs.join(' | '));
    for (const [nome, ap, o] of [['desligada', '💎 7eJ9', { w: E9, on: false }], ['sem botão', '💎 7eJ9', { w: E9 }], ['perdeu o 💎', '⭐ 7eJ9', { w: E9, on: true }], ['outra 💎 não entra sozinha', '💎 BBBB', { on: true }], ['já tem a moeda', '💎 7eJ9', { w: E9, on: true, tem: [M] }], ['10 feitas', '💎 7eJ9', { w: E9, on: true, auto: { compras: Array.from({ length: 10 }, (_, i) => ok(i)), tentativas: [], kerahContou: 1 } }]]) assert.equal((await roda(ap, 'jeito', o)).n, 0, nome);
    const v = await roda('⭐ 7eJ9', 'jeito', { w: E9, on: false, auto: { compras: [ok(1, { fim: undefined, r: undefined })], tentativas: [] }, vendas: [{ carteira: E9, mint: 'X1', at: Date.now() }] }); assert.ok(v.A.sairValidado.X1, 'ela vendeu: vende a nossa, mesmo sem 💎 e com o botão desligado');
    const f = await roda('💎 7eJ9', 'jeito', { w: E9, on: false, auto: { compras: [ok(1, { fim: undefined, r: undefined })], tentativas: [] }, sold: { X1: { ok: true, at: Date.now(), outSol: 0.0125, why: 'ela vendeu' } } }); assert.deepEqual([f.A.compras[0].r, f.pn.fechadas, f.pn.somaUsd, f.pn.on, f.pn.diamante], [25, 1, 0.25, false, true]);
    const CK = await import('./copia-kerah.mjs'), T = Date.now(), x = { compras: [ok(1, { fim: undefined, r: undefined })] }; let ela = 5; const sd = async () => ela; await CK.cuidar(x, { saldoDe: sd, now: T }); ela = 0; await CK.cuidar(x, { saldoDe: sd, now: T + 61000 }); assert.ok(!x.sairValidado); await CK.cuidar(x, { saldoDe: sd, now: T + 125000 }); assert.ok(x.sairValidado.X1, 'zerou sem o laço ver a venda');
    const av = [], g = { compras: Array.from({ length: 10 }, (_, i) => ok(i, { r: i < 4 ? 50 : -18 })) }; assert.equal(await CK.fim(g, { max: 10, carteiras: [E9] }, async (q) => av.push(q)), true); assert.match(av[0].texto, /4 de 10 no lucro, \+US\$ 0,92/); assert.equal(await CK.fim(g, { max: 10 }, async () => {}), false);
    const wt = (await import('node:fs')).readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'); assert.ok(wt.indexOf('if (V?.kerah)') < wt.indexOf("const ateS = segurando(t);") && (wt.match(/!valT\.kerah && !SUBIDA/g) || []).length === 2); console.log('Teste da cópia da 7eJ9 no perfil Kerah: ok'); }
  console.log('Teste da compra só nas diamantes: ok');
}

// 23/12 (Kerah): lista de seguidas limpa (as rápidas também saíram: menos sinais e menos lixo). As que ainda estão em avaliação não podem ser arquivadas por engano
{
  const q = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../config.json', import.meta.url), 'utf8')).seguidasArquivo;
  assert.equal(new Set(q.semVolta).size, 42); assert.ok(q.semVolta.every((w) => q.arquivar.includes(w) && q.motivos[w]));
  for (const w of ['4P7j', '4Cec', 'G6f3', 'EGfr', '6hkd', 'Ao6S', '5Buq', '5iw4', '8SMu', 'AfBK', 'TBwJ', 'Bru1', '9y92', 'HGdU', 'jWzu', '62WM', 'Bing', 'J2zt']) assert.ok(!q.arquivar.some((x) => x.startsWith(w)), `${w} não pode sair`);
  console.log('Teste da lista de seguidas: ok');
}

{ // 29/12 (Kerah): lista boa - pés-quentes, devs bons, devs para rever, aviso com 1 h de confirmação e dev liberado
  const { mkdtemp, writeFile: wf, readFile: rf, mkdir: mk } = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path'), { gzipSync } = await import('node:zlib');
  const d = await mkdtemp(path.join(os.tmpdir(), 'faro-boa-')), CH = ['FARO_ESTADO', 'FARO_BONS', 'FARO_PUSH_DIR', 'FARO_BLOQUEIO_ARQ'], env0 = Object.fromEntries(CH.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { FARO_ESTADO: d, FARO_PUSH_DIR: d, FARO_BONS: path.join(d, 'painel.json'), FARO_BLOQUEIO_ARQ: path.join(d, 'lista.json') });
  const L = await import('./bons.mjs'), V = await import('./vigias.mjs'), K = await import('./bloqueio.mjs'), MN = 60000, HR = 3600000, DD = 24 * HR, T = Date.parse('2026-12-29T15:00:00Z'), end = (p, i) => (p + String(i).replace(/\d/g, (x) => 'abcdefghij'[x])).padEnd(43, 'x');
  // PE compra 60 moedas e acerta 6 bem antes do topo; TARDE compra as mesmas boas já no topo; OUTRA compra 600 e acerta 3
  const m = (i, at, boa, quem) => ({ mint: `m${i}`, symbol: `S${i}`, ev: quem.map(([w, dt]) => [w, 'c', at + dt, 1]), vida: { nascAt: at - MN, topoPctNasc: boa ? 2000 : 40, minAteTopo: boa ? 200 : 3, topoAt: at + (boa ? 200 : 2) * MN } });
  const M = [...Array.from({ length: 60 }, (_, i) => m(`p${i}`, T - 3 * DD + i * HR, i % 10 === 0, i % 10 === 0 ? [['PE', 0], ['TARDE', 190 * MN]] : [['PE', 0], ['TARDE', 0]])), ...Array.from({ length: 600 }, (_, i) => m(`o${i}`, T - 3 * DD + i * 6 * MN, i % 200 === 0, [['OUTRA', 0], ['_radar', 0]]))];
  await mk(path.join(d, 'arq')); await wf(path.join(d, 'arq', '2026-12-28.jsonl.gz'), gzipSync(M.map((x) => JSON.stringify(x)).join('\n') + '\n{cortada'));
  const R = await L.lerMoedas(path.join(d, 'arq'), T); assert.equal(R.length, 660); const pes = L.medirPes(R, T); assert.deepEqual(pes.map((p) => [p.w, p.boas, p.n, p.taxa]), [['PE', 6, 60, 10]], 'só quem entra cedo e bem acima das outras');
  assert.deepEqual([L.medirPes(R, T + 5 * DD).length, L.medirPes(R.filter((x) => !x.boa || x.nasc < T - 2 * DD), T).length], [0, 0], 'parada há dias ou boa só em metade do período não entra');
  const tk = (o) => ({ mint: 'x', symbol: 'A', market: 'pumpfun-amm', liquidityUsd: 9000, marketCapUsd: 60000, createdAt: T - 3 * DD, ...o }), cl = (l, total) => L.classificarDev({ total: total ?? l.length, tokens: l }, T).v;
  assert.deepEqual([cl([tk(), tk()]), cl([tk(), tk({ market: 'pumpfun' })]), cl([tk(), tk({ createdAt: (T - 2 * HR) / 1000 })]), cl([tk(), tk()], 300), cl([tk(), tk()], 20), cl([]), cl([tk({ liquidityUsd: 10 })])], ['bom', 'uma viva', 'uma viva', 'fábrica', 'uma viva', 'sem dados', 'nada vivo']);
  let cons = 0; const negra = { D1: { mint: 'mp0', funil: 'Radar de carteiras (fibo sem compras)', at: T - DD }, D2: { mint: 'mp10', funil: 'Radar (dev com histórico)', at: T - DD }, D3: { mint: 'mp20', funil: 'x' }, D4: { mint: 'mo1', funil: 'x' } }, vivo = { liq: 20000, mcap: 90000 };
  const dep = { moedas: async () => R, criador: async (x) => `dev-${x}`, dev: async () => { cons++; return { total: 2, tokens: [tk(), tk()] }; }, precos: async (l) => { assert.deepEqual(l.sort(), ['mp0', 'mp10', 'mp20']); return { mp0: vivo, mp10: { ...vivo, mcap: 5e5 }, mp20: { liq: 10, mcap: 9e5 } }; }, negra: async () => negra };
  const E = await L.passada(dep, T, { ...L.G, stDia: 4 }); assert.deepEqual([cons, E.boas, E.rever.map((x) => [x.dev, x.hist])], [4, 9, [['D1', false], ['D2', true]]]); assert.equal(await L.passada(dep, T + HR), null, 'só a cada 6 h'); await L.passada(dep, T + 7 * HR); assert.equal(cons, 9, 'cada dev uma vez por semana');
  const pn = JSON.parse(await rf(path.join(d, 'painel.json'), 'utf8')); assert.deepEqual([pn.pes[0].w, pn.devs.length, pn.devs[0].vivas], ['PE', 9, 2]); const lb = L.listaBoa(Date.now() + 2 * MN); assert.deepEqual([[...lb.pes.keys()], lb.devs.size], [['PE'], 9]);
  // aviso: 2 pés-quentes, espera 1 h, avisa só a que segurou; moeda de dev bom avisa na hora
  const g = { id: 'pes', nome: 'Pés-quentes', regra: 'juntas', de: 'pes', min: 2, janelaMin: 60, confirmaMin: 60, liqMin: 5000, cadaSeg: 60 }, gd = { id: 'dev-bom', nome: 'Dev bom', regra: 'primeira', de: 'devs', cadaSeg: 30 }, Ev = { pausa: 0 }, av = [], c = (w, mint, at) => ({ w, nome: w, mint, sol: 1, usd: null, at });
  let P = { sobe: { sym: 'SOBE', px: 1, liq: 9000, mcap: 9000 }, cai: { sym: 'CAI', px: 1, liq: 9000, mcap: 9000 }, seca: { sym: 'SECA', px: 1, liq: 9000, mcap: 9000 }, nova: { sym: 'NOVA', px: 1, liq: 0, mcap: 4000 } };
  const roda = (at, cp, dv = []) => V.volta({ grupos: [g, gd] }, Ev, { agora: at, precos: async () => P, avisar: async (x) => av.push([x.titulo, x.texto]), checar: async (x) => ({ estado: x.mint === 'suja' ? 'bloqueada' : 'ok' }), boas: async (x) => ({ n: 2, compras: x.de === 'pes' ? cp : dv }) });
  const cp = ['sobe', 'cai', 'seca'].flatMap((x) => [c('A', x, T - MN), c('B', x, T)]); await roda(T, [...cp, c('A', 'so', T)], [{ ...c('DV', 'nova', T), dev: { total: 5, vivas: 2 } }, { ...c('DV', 'suja', T), dev: { total: 5, vivas: 2 } }]);
  assert.equal(av.length, 1); assert.match(av[0].join(' '), /🌟|👁️/); assert.match(av[0][1], /já fez 5 moedas e 2 seguem vivas/); await roda(T + 30 * MN, cp); assert.equal(av.length, 1, 'ainda esperando');
  P = { ...P, sobe: { ...P.sobe, px: 1.5 }, cai: { ...P.cai, px: 0.4 }, seca: { ...P.seca, px: 3, liq: 20 } }; await roda(T + 61 * MN, []); assert.equal(av.length, 2); assert.match(av[1][0], /SOBE/); assert.match(av[1][1], /2 pés-quentes entraram e ela segue subindo 1 h depois/);
  await roda(T + 63 * MN, cp); assert.equal(av.length, 2, 'uma vez por moeda'); const pp = V.paraPainel({ grupos: [g, gd] }, Ev, T + 63 * MN); assert.deepEqual(pp.grupos.map((x) => [x.de, x.carteiras, x.barrados]), [['pes', 2, 2], ['devs', 2, 1]]); assert.equal(pp.avisos[0].antes, 50);
  const boa = { pes: new Map([['PE', {}]]), devs: new Map([['DV', {}]]) }, arq = async (n) => (n === 'ao-vivo.json' ? { compras: [{ carteira: 'PE', mint: 'z', sol: 1, at: T }, { carteira: 'ZZ', mint: 'z', sol: 1, at: T }, { carteira: 'PE', mint: 'velha', sol: 1, at: T - HR }] } : { at: T, moedas: [{ mint: 'n', criador: 'DV', criada: T, devBom: { total: 3, vivas: 2 } }, { mint: 'o', criador: 'X', criada: T }] });
  assert.deepEqual([(await V.comprasBoas(g, T, { boa, arq })).compras.map((x) => x.mint), (await V.comprasBoas(gd, T, { boa, arq })).compras.map((x) => x.mint)], [['z'], ['n']]);
  // dev liberado: sai da lista negra (e a moeda dele), o posto à mão não sai, queda de gráfico não bane de novo e golpe bane
  const LV = end('Dev', 1), MAO = end('Dev', 2), NG = end('Dev', 3), m1 = end('Moeda', 1), m3 = end('Moeda', 3), m4 = end('Moeda', 4), em = new Date(Date.now() - HR).toISOString(), auto = path.join(d, 'devs-bloqueados-auto.json');
  await wf(path.join(d, 'lista.json'), JSON.stringify({ creators: [MAO], devsLiberados: [{ dev: LV, em }, { dev: MAO, em }] })); await wf(auto, JSON.stringify({ creators: { [LV]: { mint: m1, at: Date.now() - DD }, [NG]: { mint: m3, at: Date.now() - DD } }, envolvidos: {}, mints: { [m1]: { at: 1 }, [m3]: { at: 1 } } }));
  let B = await K.lerBloqueio({ forcar: true }); assert.deepEqual([B.creators.has(LV), B.creators.has(MAO), B.creators.has(NG), B.mints.has(m1), B.mints.has(m3)], [false, true, true, false, true]);
  assert.equal(await K.banirMorta({ mint: m4, creator: LV, funil: 'Radar (fibo sem compras)', soDev: true, log: () => {} }), 0); B = await K.lerBloqueio({ forcar: true }); assert.equal(B.creators.has(LV), false);
  assert.equal(await K.banirMorta({ mint: m4, creator: LV, funil: 'Radar (sem liquidez)', soDev: true, log: () => {} }), 1); B = await K.lerBloqueio({ forcar: true }); assert.deepEqual([B.creators.has(LV), B.mints.has(m4)], [true, true], 'deu golpe depois de liberado: volta para a lista negra');
  for (const k of CH) if (env0[k] == null) delete process.env[k]; else process.env[k] = env0[k]; await K.lerBloqueio({ forcar: true });
  console.log('Teste da lista boa: ok');
}

{ // 29/12 (Kerah): compras de hoje de cada carteira, contando as que saíram do painel
  const H = await import('./hoje.mjs'), T = Date.parse('2026-12-29T18:00:00Z'), SOLM = 'So11111111111111111111111111111111111111112';
  let h = H.contar(null, [{ carteira: 'A', mint: 'x', at: T }, { carteira: 'A', mint: 'x', at: T + 1 }, { carteira: 'A', mint: 'y', at: T }, { carteira: 'B', mint: SOLM, at: T }, { carteira: 'B', mint: 'z', at: Date.parse('2026-12-29T02:30:00Z') }], T);
  assert.deepEqual([h.dia, h.w], ['2026-12-29', { A: { m: { x: T, y: T }, at: T + 1 } }], 'moeda repetida, SOL e compra de ontem não contam');
  const tr = (type, assetId, txHash, blockTime = '2026-12-29T13:00:00Z') => ({ type, assetId, txHash, blockTime }), ped = [];
  const buscar = async (u) => { const w = /addresses=(\w+)/.exec(u)[1]; ped.push(w); return w === 'C' ? { ok: false, status: 429 } : { ok: true, json: async () => ({ userTrades: [tr('buy', 'x', '1'), tr('buy', 'k', '2'), tr('buy', 'rota', '3'), tr('sell', 'rota', '3'), tr('buy', 'm', '3'), tr('buy', 'velha', '4', '2026-12-29T02:59:00Z'), tr('sell', 'v', '5')] }) }; };
  h = await H.conferir(h, ['A', 'B', 'C', 'D'], T, { buscar, porVolta: 2 }); assert.deepEqual([ped, Object.keys(h.w.A.m), Object.keys(h.w.B.m)], [['A', 'B'], ['x', 'y', 'k', 'm'], ['x', 'k', 'm']]);
  h = await H.conferir(h, ['A', 'B', 'C', 'D'], T + 60000, { buscar, porVolta: 2 }); await H.conferir(h, ['A', 'B', 'C', 'D'], T + 120000, { buscar }); assert.deepEqual(ped, ['A', 'B', 'C'], 'limite da Jupiter: para 5 min');
  h = await H.conferir(h, ['D', 'A'], T + 7 * 60000, { buscar }); assert.deepEqual(ped.slice(3), ['D'], 'cada carteira de hora em hora');
  const os = await import('node:os'), path = await import('node:path'), ant = process.env.FARO_HOJE; process.env.FARO_HOJE = path.join(os.tmpdir(), `faro-hoje-${process.pid}.json`);
  H.anotar(h, 'x', { sym: 'XIS', motivo: 'dev' }); H.anotar(h, 'x', { motivo: 'morta' }); let pd = 0; const inf = async (l) => { pd++; assert.ok(!l.includes('x')); return { k: { symbol: 'KAPA', quote: 'PUMP' } }; }; await H.nomear(h, inf, T); await H.nomear(h, inf, T + 1000); assert.equal(pd, 1, 'não insiste no nome a cada volta');
  { const J = H.publicar(h, T); assert.deepEqual([J.w.A[0], J.w.A[1], J.w.A[2].length], [4, T + 1, 4]); assert.deepEqual(J.m, { x: ['XIS', 'dev'], k: ['KAPA', 'par'] }, 'nome e motivo; o primeiro motivo fica'); } if (ant == null) delete process.env.FARO_HOJE; else process.env.FARO_HOJE = ant;
  assert.deepEqual(H.contar(h, [], T + 12 * 3600000).w, {}, 'zera no dia novo'); const av = []; let g = H.contar(null, [], T - 9 * 3600000); await H.conferir(g, ['Z'], T + 8 * 60000, { buscar, log: (x) => av.push(x) }); assert.match(av[0], /não viu 3 moeda\(s\) da Z: x, k, m/); console.log('Teste das compras de hoje: ok');
}

{ // 30/12 (Kerah): cópia só com o que o Faro compraria, e carteira ligada ao dev
  const V = await import('./compravel.mjs'), G = await import('./diamante.mjs'), os = await import('node:os'), path = await import('node:path'), { mkdtemp } = await import('node:fs/promises'), T = Date.parse('2026-12-30T12:00:00Z'), DD = 86400000;
  const ds = await mkdtemp(path.join(os.tmpdir(), 'compravel-')), e1 = process.env.FARO_ESTADO; process.env.FARO_ESTADO = ds; const ped = [];
  const buscar = async (u) => { const l = u.split('query=')[1].split(','); ped.push(l.length); return { ok: true, json: async () => l.filter((m) => m !== 'some').map((m) => ({ id: m, dev: 'D' + m, audit: { devMints: 3 }, firstPool: { createdAt: '2026-12-29T00:00:00Z' } })) }; };
  let d = await V.lerDevs(['a', 'b', 'some', 'a'], { buscar, agora: T }); assert.deepEqual([d.a.slice(0, 3), d.some[0], ped], [['Da', 3, Date.parse('2026-12-29T00:00:00Z')], null, [3]]);
  await V.lerDevs(['a', 'some'], { buscar, agora: T + 3600000 }); assert.equal(ped.length, 1, 'já lidas não pedem de novo'); await V.lerDevs(['a', 'some'], { buscar, agora: T + 25 * 3600000 }); assert.deepEqual(ped, [3, 1], 'a que faltou tenta no dia seguinte');
  const av = []; d = await V.lerDevs(['z'], { buscar: async () => ({ ok: false, status: 429 }), agora: T, log: (x) => av.push(x) }); assert.ok(!d.z && /429/.test(av[0]), 'recusa não vira "sem dev"');
  if (e1 == null) delete process.env.FARO_ESTADO; else process.env.FARO_ESTADO = e1;
  const cop = (n, f, r = () => 10) => ({ c: Object.fromEntries(Array.from({ length: n }, (_, i) => ['m' + i, [T - (n - i) * DD / 2, r(i)]])), d: Object.fromEntries(Array.from({ length: n }, (_, i) => ['m' + i, [...f(i), T]])) });
  const a = cop(9, (i) => [i < 8 ? 'DEV' : 'x', 168, T - (9 - i) * DD / 2 - 2000]), ma = V.medirCompra(a.c, a.d); assert.deepEqual([ma.n, ma.de, ma.logo, ma.mesmoDev], [0, 9, 9, { dev: 'DEV', n: 8, de: 9 }], 'o caso da 4o64');
  const b = cop(40, (i) => ['d' + i, i % 2 ? 2 : 40, null], (i) => (i % 2 ? 12 : -9)), mb = V.medirCompra(b.c, b.d); assert.deepEqual([mb.n, mb.media, mb.mesmoDev], [20, 12, null]); assert.equal(V.medirCompra(b.c, b.d, (dev) => dev === 'd1').n, 19, 'lista negra sai da conta');
  assert.equal(V.medirCompra({ q: [T, 5] }, {}).de, 0, 'sem dev conhecido não conta');
  const vf = { vivas: { n: 3, media: 8 }, fora: { n: 9, media: 8 } }, bom = cop(40, (i) => ['d' + i, 1, null], (i) => 12 + (i % 3)).c;
  assert.equal(G.provaCopia(bom, vf).ok, true, 'sem a leitura dos devs, a regra antiga'); assert.equal(G.provaCopia(bom, { ...vf, compra: { de: 40, n: 20, media: 9 } }).ok, true);
  assert.match(G.provaCopia(bom, { ...vf, compra: { de: 40, n: 5, media: 9 } }).falta.join(), /5 de 8 moedas que o Faro compraria/); assert.match(G.provaCopia(bom, { ...vf, compra: { de: 40, n: 20, media: -3 } }).ruim.join(), /Faro compraria, copiar dá -3/); assert.match(G.provaCopia(bom, { ...vf, compra: { de: 0, n: 0 } }).falta.join(), /ver o dev/);
  const crit = { dias: 9, completo: true, giro: 8, maxCompras: 3, maxOps: 8, rajada: 0, holdMin: 30, realSol: 20, usdDia: 60, pesoMelhor: 0.3, vendidas: 12, gestao: { n: 12, media: 20, semMelhor: 9 } }, md = { at: T - DD, crit, lixo: { n: 12, pct: 10 } };
  assert.equal(G.decidir('⭐', md, bom, T, { ...vf, compra: { de: 40, n: 20, media: 9 } }).icone, '💎'); const lg = G.decidir('⭐', md, bom, T, { ...vf, compra: { de: 9, n: 0, mesmoDev: { dev: 'DEV', n: 8, de: 9 } } }); assert.equal(lg.icone, '🧪'); assert.match(lg.motivos[0], /8 de 9 moedas dela são do mesmo dev/);
  console.log('Teste das moedas que o Faro compraria: ok');
}
{ // 30/12: carteira, compra e venda sem depender só da Alchemy
  const A = await import('./api.mjs'), f0 = globalThis.fetch, r0 = process.env.SOLANA_RPC_URL, k0 = process.env.JUPITER_API_KEY; process.env.SOLANA_RPC_URL = 'https://robo2.teste/'; delete process.env.JUPITER_API_KEY; const usados = [];
  const corpo = (method, params = []) => ({ method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) }), ok = (j) => new Response(JSON.stringify(j), { status: 200 }), nao = (s) => new Response('{}', { status: s }), P22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  let jup = () => ok({ amount: '5', uiAmount: 0.1, tokens: { MOEDA: [{ account: 'C1', amount: '2500000', uiAmount: 2.5, uiAmountString: '2.5', decimals: 6, programId: P22, lamports: '767350', isFrozen: false }] } });
  globalThis.fetch = async (u) => { usados.push(new URL(u).host); if (/holdings/.test(u)) return jup(); if (/robo2/.test(u)) return nao(429); if (/publicnode/.test(u)) return fora ? nao(403) : ok({ id: 7, result: 'foi' }); return nao(429); }; let fora = false;
  assert.equal((await (await A.fetchRpc(null, corpo('sendTransaction', ['x']))).json()).result, 'foi', 'Alchemy no limite: a venda sai pelo próximo'); assert.equal(usados.length, 2); await A.fetchRpc(null, corpo('sendTransaction', ['y'])); assert.equal(usados.length, 3, 'lembra quem atendeu');
  fora = true; const j = await (await A.fetchRpc(null, corpo('getTokenAccountsByOwner', ['DONO', { programId: P22 }]))).json(); assert.deepEqual([j.id, j.result.value.length, j.result.value[0].account.data.parsed.info.tokenAmount.amount], [7, 1, '2500000'], 'todos recusam: as contas vêm da Jupiter');
  assert.equal((await A.fetchRpc(null, corpo('getBalance', ['DONO']))).status, 429, 'outra consulta devolve a recusa');
  process.env.SOLANA_RPC_URL_2 = 'https://reserva.teste/'; usados.length = 0; await A.fetchRpc(null, corpo('getLatestBlockhash')); assert.equal(usados[0], 'reserva.teste', 'a chave de reserva vem primeiro na compra e na venda'); delete process.env.SOLANA_RPC_URL_2;
  assert.deepEqual(await A.getWalletHoldings('DONO'), [{ mint: 'MOEDA', amount: 2.5, decimals: 6 }]);
  jup = () => ok({ erro: 1 }); await assert.rejects(A.getWalletHoldings('OUTRO'), /RPC/, 'resposta estranha da Jupiter não vira carteira vazia');
  globalThis.fetch = f0; if (r0 === undefined) delete process.env.SOLANA_RPC_URL; else process.env.SOLANA_RPC_URL = r0; if (k0 !== undefined) process.env.JUPITER_API_KEY = k0; console.log('Teste das reservas de leitura, compra e venda: ok');
}

{ // 30/12: chave da Helius colada no painel
  const R = await import('./reserva.mjs'), A = await import('./api.mjs'), os = await import('node:os'), path = await import('node:path'), fs = await import('node:fs/promises'), { spawn } = await import('node:child_process'), { religarPainel } = await import('./religar-painel.mjs');
  const K = '00000000-1111-2222-3333-444444444444', dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reserva-')), d0 = process.env.FARO_PUSH_DIR; process.env.FARO_PUSH_DIR = dir;
  assert.equal(R.endereco(` ${K} `), `https://mainnet.helius-rpc.com/?api-key=${K}`); assert.equal(R.endereco(`https://mainnet.helius-rpc.com/?api-key=${K}&x=1`), `https://mainnet.helius-rpc.com/?api-key=${K}`);
  for (const ruim of ['', 'oi', `http://mainnet.helius-rpc.com/?api-key=${K}`, `https://helius-rpc.com.golpe.io/?api-key=${K}`, `https://127.0.0.1/?api-key=${K}`, `https://a@mainnet.helius-rpc.com/?api-key=${K}`]) assert.throws(() => R.endereco(ruim), /Não reconheci/);
  const resp = (s, j) => async () => new Response(JSON.stringify(j), { status: s });
  await assert.rejects(R.salvar(K, { buscar: resp(401, {}) }), /recusou/); assert.equal(R.reserva(), null, 'chave recusada não fica');
  const e = await R.salvar(K, { buscar: resp(200, { result: {} }), agora: 5 }); assert.deepEqual(e, { tem: true, at: 5 }); assert.ok(!JSON.stringify(e).includes(K), 'nunca devolve a chave'); assert.equal((await fs.stat(path.join(dir, 'rpc-reserva.json'))).mode & 0o777, 0o600);
  const f0 = globalThis.fetch, us = []; globalThis.fetch = async (u) => { us.push(new URL(u).host); return new Response('{"result":1}', { status: 200 }); }; await A.fetchRpc(null, { body: JSON.stringify({ method: 'metodoNovo' }) }); globalThis.fetch = f0; assert.equal(us[0], 'mainnet.helius-rpc.com', 'compra e venda usam a chave colada');
  // o painel de verdade: exige a origem certa, não mostra a chave, remove
  const porta = 18000 + process.pid % 2000, p = spawn(process.execPath, [new URL('../infra/painel.mjs', import.meta.url).pathname], { env: { ...process.env, FARO_PAINEL_PORTA: String(porta) }, stdio: 'ignore' }), url = `http://127.0.0.1:${porta}/radar/chave-compra`;
  // node:http direto: outros testes trocam o fetch global
  const http = await import('node:http'), fetch = (u, o = {}) => new Promise((ok, no) => { const q = http.request(u, { method: o.method || 'GET', headers: o.headers }, (r) => { let t = ''; r.on('data', (x) => { t += x; }); r.on('end', () => ok({ status: r.statusCode, text: async () => t, json: async () => JSON.parse(t) })); }); q.on('error', no); q.end(o.body); });
  try {
    let g = null; for (let i = 0; i < 40 && !g; i++) { await new Promise((r) => setTimeout(r, 150)); g = await fetch(url).catch(() => null); }
    const txt = await g.text(); assert.deepEqual(JSON.parse(txt), { tem: true, at: 5 }); assert.ok(!txt.includes(K)); const post = (b, o) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(o ? { Origin: o } : {}) }, body: JSON.stringify(b) });
    assert.equal((await post({ remover: true })).status, 403); assert.equal((await post({ remover: true }, 'https://outro.site')).status, 403); const er = await post({ chave: 'abc' }, 'https://meufaro.tech'); assert.deepEqual([er.status, /Não reconheci/.test(await er.text())], [400, true]);
    assert.deepEqual(await (await post({ remover: true }, 'https://meufaro.tech')).json(), { ok: true, tem: false, at: null });
    assert.equal(religarPainel(new URL('..', import.meta.url).pathname, () => {}, { matar: () => assert.fail('painel em dia não reinicia') }), 0);
  } finally { p.kill(); }
  { const raiz = path.join(dir, 'repo'), pr = path.join(dir, 'proc'); await fs.mkdir(path.join(raiz, 'infra'), { recursive: true }); await fs.mkdir(path.join(raiz, 'scanner')); const m = [];
    for (const [id, arg] of [['11', path.join(raiz, 'infra', 'painel.mjs')], ['12', path.join(raiz, 'scanner', 'index.mjs')], ['13', '/outro/infra/painel.mjs']]) { await fs.mkdir(path.join(pr, id), { recursive: true }); await fs.writeFile(path.join(pr, id, 'cmdline'), `/usr/bin/node\0${arg}\0`); await fs.symlink(raiz, path.join(pr, id, 'cwd')); }
    await new Promise((r) => setTimeout(r, 30)); for (const f of ['infra/painel.mjs', 'scanner/reserva.mjs']) await fs.writeFile(path.join(raiz, f), ''); assert.equal(religarPainel(raiz, () => {}, { proc: pr, matar: (x) => m.push(x) }), 1); assert.deepEqual(m, [11], 'só o painel desta pasta'); }
  if (d0 === undefined) delete process.env.FARO_PUSH_DIR; else process.env.FARO_PUSH_DIR = d0; console.log('Teste da chave colada no painel: ok');
}

{ // 30/12: chave da Dexploit colada no painel
  const R = await import('./reserva.mjs'), D = await import('./dexploit-diario.mjs'), os = await import('node:os'), path = await import('node:path'), fs = await import('node:fs/promises'), dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dexk-')), a0 = { p: process.env.FARO_PUSH_DIR, k: process.env.DEXPLOIT_KEY };
  process.env.FARO_PUSH_DIR = dir; process.env.DEXPLOIT_KEY = 'a-do-servidor'; const K = 'chave_de_teste_1234567890'; let cab = null;
  const resp = (s, j) => async (u, o) => { cab = [u, o.headers['X-API-Key']]; return new Response(JSON.stringify(j), { status: s }); };
  assert.equal(D.chave(), 'a-do-servidor'); await assert.rejects(R.salvarDex('oi'), /Não reconheci/); await assert.rejects(R.salvarDex(K, { buscar: resp(401, {}) }), /recusou/); assert.equal(D.chave(), 'a-do-servidor', 'recusada não troca');
  const e = await R.salvarDex(` ${K} `, { buscar: resp(200, { monthly_remaining: 3400 }), agora: 7 }); assert.deepEqual([e, cab], [{ tem: true, at: 7, saldo: 3400 }, ['https://api.dexploit.dev/credits', K]]); assert.equal(D.chave(), K, 'a colada vale no lugar'); assert.equal((await fs.stat(path.join(dir, 'dexploit-chave.json'))).mode & 0o777, 0o600);
  assert.deepEqual(await R.removerDex(), { tem: false, at: null, saldo: null }); assert.equal(D.chave(), 'a-do-servidor', 'removida, volta a do servidor');
  for (const [n, v] of [['FARO_PUSH_DIR', a0.p], ['DEXPLOIT_KEY', a0.k]]) if (v === undefined) delete process.env[n]; else process.env[n] = v; console.log('Teste da chave da Dexploit no painel: ok');
}

{ // 30/12: stop móvel ao vivo (leitura a cada 3 s)
  const { trailVivo, topoSustentado } = await import('./trail-vivo.mjs'), A = await import('./api.mjs'), O = { ativarPct: 20, seguirAPartirPct: 20, distanciaPct: 12, minimoTravadoPct: 5 }, corre = (P) => { const v = {}; let r = null; P.forEach((p, i) => { r = trailVivo(v, p, 1, i * 3000, O) || r; }); return [v, r]; }, sobe = (ate, n) => Array.from({ length: n }, (_, i) => 1 + (ate - 1) * (i + 1) / n);
  assert.equal(corre(Array(20).fill(1.19))[1], null, 'abaixo de +20% não liga'); assert.equal(+corre(Array(20).fill(1.2))[1].stop.toFixed(3), 1.056); assert.equal(+corre(Array(20).fill(1.6))[1].stop.toFixed(3), 1.408, '+60% garante +41%');
  assert.equal(corre([1, 1, 1, 1, 1, 9, 1, 1, 1, 1, 1])[1], null, 'pico de um instante não liga'); const [v] = corre([...sobe(1.6, 10), ...Array(5).fill(1.6), 1.3, 1.1, 0.9]); assert.equal(+v.stop.toFixed(3), 1.408, 'nunca desce');
  assert.equal(topoSustentado([[0, 5], [30000, 5], [33000, 5], [36000, 5]], 36000), 0, 'buraco na leitura não afirma topo');
  const depois = (ms, x) => new Promise((ok) => setTimeout(() => ok(x), ms)), nao = async (m) => { throw new Error(m); };
  let b = 0; assert.equal(await A.primeiroQueResponder(async () => 'a', async () => { b++; return 'b'; }, 50), 'a'); await depois(80); assert.equal(b, 0, 'respondeu logo: nem chama a reserva');
  assert.equal(await A.primeiroQueResponder(() => depois(300, 'a'), async () => 'b', 30), 'b'); assert.equal(await A.primeiroQueResponder(() => nao('um'), async () => 'b', 5000), 'b'); assert.equal(await A.primeiroQueResponder(() => depois(60, 'a'), () => nao('dois'), 10), 'a'); await assert.rejects(A.primeiroQueResponder(() => nao('um'), () => nao('dois'), 10), /um/);
  const src = await readFile(new URL('./run.mjs', import.meta.url), 'utf8'); assert.ok(src.indexOf("T('simulação completa')") > src.indexOf("T('compra e simulação')"), 'a compra não espera a simulação completa');
  console.log('Teste do stop móvel ao vivo: ok');
}

{ // 30/12: teste do jeito dela (2ª vela verde depois da queda), sem rede
  const M = await import('./meu-jeito.mjs'), T = 1798600000000 - (1798600000000 % 300000), vela = (L, vol = 1000) => L.map(([o, c, h, l], i) => [T + i * 60000, o * 1e-5, (h ?? Math.max(o, c)) * 1e-5, (l ?? Math.min(o, c)) * 1e-5, c * 1e-5, Array.isArray(vol) ? vol[i] : vol, T + (i + 1) * 60000]);
  const base = [[1, 2], [2, 1.7], [1.7, 1.5], [1.5, 1.6], [1.6, 1.7]], s = M.sinal(vela(base)); assert.equal(s.px, 1.7e-5); assert.equal(Math.round(s.queda), 25); assert.equal(M.sinal(vela(base.slice(0, 4))), null, 'na 1ª verde ainda não'); assert.ok(M.sinal(vela(base.slice(0, 4)), { ...M.J, verdes: 1 }));
  assert.equal(M.sinal(vela([...base, [1.7, 1.8]])), null, 'na 3ª já passou'); assert.equal(M.sinal(vela([[1, 2], [2, 0.7], [0.7, 0.8], [0.8, 0.9]])), 'fora', 'caiu 65% do topo'); assert.equal(M.sinal(vela([[1, 2], [2, 0.7], [0.7, 3], [3, 2.4], [2.4, 2.5], [2.5, 2.6]])), 'fora', 'quem já caiu mais de 60% não volta');
  assert.equal(M.sinal(vela(base.map((x) => x.map((y) => y / 4)))), null, 'abaixo de US$ 5 mil'); assert.equal(M.sinal(vela(base, [1000, 1000, 1000, 1000, 500])), null, 'volume menor que na queda'); assert.equal(M.sinal(vela(base, 100)), null, 'parada'); assert.equal(M.sinal(vela([[1, 2], [2, 1.95], [1.95, 1.97], [1.97, 1.99]])), null, 'quase não corrigiu');
  const at = T + 300000, dep = (L) => vela(L).map((x, i) => [at + i * 60000, ...x.slice(1, 6)]), e = 1e-5, ok = (L, sd = 'radar', fim = Infinity) => M.sair(dep(L), e, at, sd, M.J, fim === 'ok' ? at + L.length * 60000 : fim);
  assert.deepEqual([+ok([[1, 0.9], [0.9, 0.8]]).r.toFixed(2), ok([[1, 0.9], [0.9, 0.8]]).por], [-21.05, 'stop']); assert.equal(ok([[1, 1.6], [1.6, 1.3]]).por, 'stop móvel'); assert.ok(ok([[1, 1.6], [1.6, 1.3]]).r > 30); assert.equal(ok([[1, 1.5, 1.5, 0.8]], 'm50').por, 'stop', 'na mesma vela vale o pior'); assert.equal(ok([[1, 1.55]], 'm50').r, 46.5);
  assert.equal(ok([[1, 1.1]], 'radar', at + 3600000).r, -100, 'parou de negociar: perda total'); assert.equal(+ok([[1, 1.1]], 'radar', 'ok').r.toFixed(1), 6.5); assert.equal(M.sair([], e, at, 'radar', M.J, at + 9e6).r, -100);
  const duas = [...base, [1.7, 1.3], [1.3, 1.2], [1.2, 1.35], [1.35, 1.5], [1.5, 2.5], [2.5, 2.4]], ops = M.simular(vela(duas).map((x) => x.slice(0, 6)), { tf: 1, verdes: 2, saida: 'm50' }, M.J, T + duas.length * 60000); assert.deepEqual(ops.map((x) => x.por), ['stop', 'meta'], 'entra de novo na mesma moeda');
  assert.equal(M.juntar(vela(duas).map((x) => x.slice(0, 6)), 5).length, 3); assert.equal(M.VAR.length, 18);
  const E = {}; let falhas = 0; await M.passada({ moedas: [{ mint: 'a', criada: T }, { mint: 'b', criada: T }], E, salvar: () => {}, espera: async () => {}, agora: () => T + duas.length * 60000, buscar: async (m) => { if (m === 'b' && !falhas++) throw new Error('429'); return vela(duas).map((x) => x.slice(0, 6)); } });
  assert.equal(E.pronto, false, 'a que falhou fica para a próxima'); assert.equal(E.S['1min-2verde-m50'].n, 2); await M.passada({ moedas: [{ mint: 'a', criada: T }, { mint: 'b', criada: T }], E, salvar: () => {}, espera: async () => {}, agora: () => T + duas.length * 60000, buscar: async () => vela(duas).map((x) => x.slice(0, 6)) }); assert.equal(E.pronto, true); assert.equal(E.R.length, 2, 'continua de onde parou');
  { const ar = [[5.548, 6.033, 6.519, 5.548], [6.033, 6.554, 6.563, 5.366], [6.554, 7.309, 7.541, 6.254], [7.309, 5.724, 7.309, 5.71], [5.724, 6.971, 7.248, 4.593], [6.971, 4.759, 6.971, 4.32], [4.759, 3.728, 4.976, 3.361], [3.728, 4.613, 4.859, 3.561]].map((x) => x.map((y) => y / 10)), a = M.armar(vela(ar)); assert.equal(+(a.topo1 * 1e6).toFixed(3), 4.859, 'ARENA: arma na 1ª verde'); assert.equal(+(a.nasc * 1e6).toFixed(3), 5.548); assert.equal(M.armar(vela(ar.slice(0, 7))), null);
    const q = []; ar.forEach(([o, c, h, l], i) => { const P = [[o, h > o ? h : o], [h, l], [l, (l + c) / 2], [(l + c) / 2, c]]; P.forEach(([x, y], k) => q.push([T + i * 60000 + k * 15000, x * 1e-5, Math.max(x, y) * 1e-5, Math.min(x, y) * 1e-5, y * 1e-5, 300])); }); [[0.461, 0.575], [0.575, 0.572], [0.572, 0.536], [0.536, 1.13], [1.13, 1.1], [1.1, 1.3], [1.3, 1.1], [1.1, 0.9]].forEach(([x, y], k) => q.push([T + 8 * 60000 + k * 15000, x * 1e-5, Math.max(x, y) * 1e-5, Math.min(x, y) * 1e-5, y * 1e-5, 800]));
    const o = M.simular15(q, M.J, T + 10 * 60000); assert.ok(o.durante[0] > 50, `durante pega a alta (${o.durante})`); assert.ok(!o.fecha, 'fechada já correu demais'); assert.ok(!o.antes, 'a regra antiga nem via: a 2ª passou do topo de antes'); }
  { // 16:45, MogOffs de verdade (velas de 1 min, em milionésimos): entrou às 16:29 com volume comum e a 2ª subida veio com 11x
    const L = '4.66 5.43 4.66 5.43 405|5.43 5.43 4.24 4.56 1115|4.56 4.56 3.81 4.24 478|4.24 4.75 4.24 4.47 290|4.47 4.48 4.26 4.48 148|4.48 5.7 4.48 5.7 517|5.7 5.7 4.7 4.8 359|4.8 5.54 4.8 5.32 577|5.32 10.91 5.32 9.5 3506|9.5 10.56 8.92 8.92 1146|8.92 8.97 8.09 8.79 1121|8.79 10.83 8.24 10.83 964|10.83 12.44 10.37 11.25 1351|11.25 11.3 9.89 9.89 356|9.89 10.15 9.59 9.59 291|9.59 9.59 8.42 8.8 424|8.8 8.88 8.77 8.86 128|8.86 9.13 8.35 8.79 554|8.79 8.79 8 8 348|8 8 6.7 7.31 850|7.31 7.31 6.67 6.88 321|6.88 6.88 6.64 6.64 129|6.64 10.77 6.31 9.57 3968|9.57 16.71 9.46 16.08 4137|16.08 16.08 14.42 14.91 765|14.91 15.15 12.67 12.67 705'.split('|').map((x) => x.split(' ').map(Number)), faz = (V) => { const q = []; V.forEach(([o, h, l, c, v], i) => { const m = (l + c) / 2, P = c > o ? [[o, l], [l, (l + h) / 2], [(l + h) / 2, h], [h, c]] : [[o, h], [h, m], [m, l], [l, c]]; P.forEach(([x, y], k) => q.push([T + i * 60000 + k * 15000, x * 1e-6, Math.max(x, y) * 1e-6, Math.min(x, y) * 1e-6, y * 1e-6, v / 4])); }); return q; };
    const q = faz(L), fim = T + 40 * 60000, o = M.simularVol(q, M.J, fim); assert.deepEqual(o.durante, M.simular15(q, M.J, fim).durante, 'a regra de hoje dá igual nos dois testes'); assert.ok(o.duranteForca[1] < 3, 'a entrada de 16:29 tinha volume comum'); assert.ok(o.forte5Forca[0] > 10, 'a de 16:40 tinha 11x'); assert.equal(o.forte5.length, 1);
    assert.equal(o.expl5.length, 1); assert.ok(o.expl5Forca[0] >= 5 && o.expl5[0] > 0, 'dentro da 1ª verde das 16:39, com 5x o volume'); { const P = '2.19 13.17 2.19 11.1 11931|11.1 28.02 11.1 23.24 25309|23.24 23.64 11.28 15.14 11486|15.14 25.43 13.15 22.79 7678|22.79 24.37 19.76 21.71 4165|21.71 21.9 17.2 18.78 3692|18.78 23.29 18.42 19.98 2029|19.98 20.48 9.36 12.69 4632|12.69 15.18 11.64 13.13 2441|13.13 14.1 12.03 13.31 1290|13.31 18.3 13.31 18.3 1715|18.3 20.1 18.2 19.28 169|19.28 19.53 18.9 19.28 49|19.28 19.28 18.66 19.21 111|19.21 38.51 19.21 37.73 6478|37.73 41.42 34.94 36.06 4439|36.06 44.25 35.58 42.19 4427'.split('|').map((x) => x.split(' ').map(Number)), v = M.simularVol(faz(P), M.J, fim, M.VAR4), w = M.simularVol(faz(P), M.J, fim); assert.ok(!w.durante && !w.expl5, 'PNN: caiu mais de 60%, hoje fica fora'); assert.equal(v.volta3?.length, 1); assert.equal(v.fechou3?.length, 1, 'PNN: compra quando a vela da explosão fecha'); assert.ok(v.volta3Forca[0] >= 3); { const g = M.simularVol(q, M.J, fim, M.VAR4); assert.ok(!g.volta3, 'a MogOffs não caiu 60%'); assert.ok(g.salto5?.length >= 1, 'mas o salto de volume dela conta'); assert.ok(g.fechou10Forca?.[0] > 10 && g.fechou10[0] > 20, `MogOffs: compra às 16:40, depois da vela fechar (${g.fechou10})`); } }
    assert.equal(M.forcaVol(300, [[0, 0, 0, 0, 0, 100], [0, 0, 0, 0, 0, 50], [0, 0, 0, 0, 0, 150]]), 3); assert.equal(M.forcaVol(300, []), 0); }
  { // 17:15: folga do stop móvel. Compra a 1, vai a 1,30, balança até 1,10 e sobe a 1,80
    const c = [[1, 1.3], [1.3, 1.1], [1.1, 1.5], [1.5, 1.8], [1.8, 1.2]].map(([o, k], i) => [T + i * 60000, o, Math.max(o, k), Math.min(o, k), k, 100]), s = (id) => M.sairCom(c, 1, T, M.SAIDAS[id], M.J, T + 6 * 60000).r;
    assert.ok(s('s20x12') < 10 && s('s20x12') > 5, `hoje sai no balanço (${s('s20x12')})`); assert.ok(s('s30x25') > 20, `com folga pega a alta (${s('s30x25')})`); assert.ok(s('meia') > s('s20x12') && s('meia') < s('s30x25'), `metade fica no meio (${s('meia')})`);
    const d = [[1, 0.9], [0.9, 0.7]].map(([o, k], i) => [T + i * 60000, o, o, k, k, 100]); assert.ok(Math.abs(M.sairCom(d, 1, T, M.SAIDAS.s30x25, M.J, T + 3 * 60000).r + 21.05) < 0.2, 'o stop de -15% não muda'); }
  { // 31/12 16:34: pedaço que corre. Compra a 1, vai a 2,1, cai a 1,3 (menos de 50% do topo), sobe a 6 e desaba a 2
    const mk = (L) => L.map(([o, k], i) => [T + i * 60000, o, Math.max(o, k), Math.min(o, k), k, 100]), c = mk([[1, 1.15], [1.15, 2.1], [2.1, 1.3], [1.3, 6], [6, 2]]), s = (S) => M.sairCom(c, 1, T, S, M.J, T + 6 * 60000).r;
    assert.ok(Math.abs(s(M.CORRE.corre50) - (50 + (3 * 0.97 - 1) * 50 - 3.5)) < 0.5, `metade em +100% e o resto a 50% do topo (${s(M.CORRE.corre50)})`); assert.ok(s(M.CORRE.corre50) > s(M.SAIDAS.s20x12)); assert.ok(s(M.CORRE.corre50quarto) < s(M.CORRE.corre50));
    const e = mk([[1, 2.05], [2.05, 0.8]]); assert.ok(Math.abs(M.sairCom(e, 1, T, M.CORRE.corre50, M.J, T + 3 * 60000).r - (50 + (1.025 * 0.97 - 1) * 50 - 3.5)) < 1.6, 'depois de +100% o resto não perde');
    // volta: nasce a 5, topo 40, cai a 8 (80%), faz fundo e volta a dobrar com volume
    const L = [[5, 20, 4000], [20, 40, 6000], [40, 15, 5000], [15, 8, 3000], [8, 9, 300], [9, 8.5, 300], [8.5, 9.5, 300], [9.5, 14, 2500], [14, 22, 6000], [22, 40, 6000], [40, 60, 6000], [60, 30, 6000]], q = []; L.forEach(([o, k, v], i) => { for (let z = 0; z < 4; z++) { const x = o + (k - o) * z / 4, y = o + (k - o) * (z + 1) / 4; q.push([T + i * 60000 + z * 15000, x * 1e-6, Math.max(x, y) * 1e-6, Math.min(x, y) * 1e-6, y * 1e-6, v / 4]); } });
    const fim = T + 13 * 60000, w = M.simularVolta(q, M.J, fim), z = M.simular7(q, M.J, fim); assert.ok(!z.s20x12, 'hoje quem caiu mais de 60% fica fora'); assert.equal(w.dobrou?.length, 1, JSON.stringify(w)); assert.ok(w.dobrou[0] > 30); assert.ok(z.dobrouCorre[0] > 0); assert.ok(Object.keys(z).every((k) => M.VAR7.some((x) => x.id === k))); assert.ok(!Object.keys(M.simularVolta(q.slice(0, 8), M.J, T + 3 * 60000)).length, 'sem tombo não é volta'); }
  console.log('Teste do jeito dela: ok');
}


{ // 30/12: perfil Meu jeito (scanner/jeito.mjs), sem rede
  const Q = await import('./jeito.mjs'), T = 1798600000000 - (1798600000000 % 60000), W = 'M1nt', i0 = { symbol: 'ABC', mcap: 9000, liq: 0, buys5: 80, sells5: 40, criada: T - 3600000, quote: 'SOL', px: 1.7e-5 };
  const vela = (L, fim) => L.map(([o, c], k) => [fim - (L.length - k) * 60000, o * 1e-5, Math.max(o, c) * 1e-5, Math.min(o, c) * 1e-5, c * 1e-5, 1000]), boas = [[1, 2], [2, 1.7], [1.7, 1.5], [1.5, 1.6], [1.6, 1.7]];
  assert.equal(Q.motivoFora(i0, Q.P, T), null); for (const [x, m] of [[{ mcap: 2400 }, /market/], [{ buys5: 24, sells5: 5 }, /poucas/], [{ criada: T - 7 * 3600000 }, /velha/], [{ quote: 'PUMP' }, /par/]]) assert.match(Q.motivoFora({ ...i0, ...x }, Q.P, T), m);
  const D = { alto: [], risco: [], rede: { agoraPct: 1 }, lpTravadaPct: 100 }, B = { estado: 'ok' }; assert.equal(Q.julgarDev(B, D, i0).ok, true); assert.ok(Q.julgarDev({ estado: 'bloqueada', motivo: 'x' }, null, i0).nunca); assert.ok(Q.julgarDev(B, { ...D, alto: ['dev em série'] }, i0).espera, 'nas Recém-lançadas o histórico segue travando'); assert.ok(Q.julgarDev(B, { ...D, rede: {} }, i0).espera, 'dev sem leitura não compra'); assert.ok(Q.julgarDev(B, { ...D, rede: { agoraPct: 9 } }, i0).espera); assert.ok(Q.julgarDev(B, { ...D, lpTravadaPct: 0 }, { ...i0, liq: 5000 }).espera); assert.ok(Q.julgarDev({ estado: 'desconhecido' }, null, i0).espera);
  { const bl = { estado: 'bloqueada', motivo: 'Dev na lista negra (golpe)' }, liv = (b, d) => Q.julgarDev(b, d, i0, Q.P, true); assert.equal(liv(bl, D).ok, true, 'dev na lista negra passa se a seguida está no lucro'); assert.ok(Q.julgarDev(bl, null, i0).espera, 'sem seguida no lucro, espera'); assert.ok(liv(bl, { ...D, rede: { agoraPct: 12 } }).espera, 'mas o dev nesta moeda tem de estar ok'); assert.ok(liv(bl, { ...D, risco: ['dev transferiu moedas para 2 carteira(s) que seguram 9%'] }).espera); { const tr = ['dev transferiu moedas para outra carteira (1x)']; assert.equal(liv(B, { ...D, risco: tr, rede: { agoraPct: 0, escondidoPct: 0 } }).ok, true, 'transferiu mas não sobrou nada'); assert.ok(liv(B, { ...D, risco: tr }).espera, 'sem saber quanto sobrou, espera'); }
    assert.ok(liv({ estado: 'bloqueada', motivo: 'Moeda marcada para banir' }, D).nunca); assert.ok(liv({ estado: 'bloqueada', motivo: 'Dev comprou grande no lançamento (16 SOL)' }, D).nunca); assert.equal(liv(B, { ...D, alto: ['dev em série: já criou 40 moedas'] }).ok, true); assert.ok(liv(B, { ...D, alto: ['dev desconhecido (sem dados)'] }).espera);
    const g = (n) => `2 carteiras de despejo de golpes anteriores (${n}) com 3,1% desta moeda`; assert.equal(Q.despejoVende(g('ECHO')), false, 'só a ECHO: segue pelos stops'); assert.equal(Q.despejoVende(g('MiaoMiao')), true); assert.equal(Q.despejoVende(g('ECHO; MiaoMiao')), true); assert.equal(Q.despejoVende('Dev já fez golpe antes (X): está na lista negra'), false); { const o = (n) => liv(B, { ...D, alto: [`lista negra entre os donos: ${g(n)}`] }); assert.match(o('MiaoMiao').nunca, /MiaoMiao/, '01/01 17:49: Miao barra a compra'); assert.deepEqual([o('ECHO').ok, o('ECHO').despejo], [true, undefined], 'ECHO segue normal'); assert.ok(liv(B, { ...D, alto: [`lista negra entre os donos: ${g('SHEEP')}`], rede: { agoraPct: 9 } }).nunca); } }
  { const L = new Map(); let olhou = 0, pc = 1; const f = { olhar: async () => { olhou++; return { alto: [], motivos: pc == null ? ['análise do dev pela blockchain falhou (RPC do robô ocupado (429))'] : [], rede: pc == null ? undefined : { agoraPct: pc, dev: 'd', supply: 1 } }; }, agora: async () => 7, donos: async () => null };
    assert.equal((await Q.lerDev(L, 'a', f, T)).rede.agoraPct, 1); assert.equal((await Q.lerDev(L, 'a', f, T + 60000)).rede.agoraPct, 7, 'no meio lê só quanto segura agora'); assert.equal(olhou, 1); await Q.lerDev(L, 'a', f, T + 31 * 60000); assert.equal(olhou, 2);
    pc = null; const e = await Q.lerDev(L, 'b', f, T); assert.match(Q.julgarDev(B, e, i0).espera, /sem leitura.*429/); await Q.lerDev(L, 'b', f, T + 60000); assert.equal(olhou, 3, 'falhou: espera 3 min'); pc = 0; assert.equal(Q.julgarDev(B, await Q.lerDev(L, 'b', f, T + 200000), i0).ok, true);
    const { olharDev } = await import('./forca.mjs'), f0 = globalThis.fetch; let viu = 0; globalThis.fetch = async () => new Response('{}', { status: 404 }); try { const r = await olharDev('Hq46Cnwx2zXJJhEj4Ktbavpe8SvENFP2z1u8i9mGpump', { rpcDireto: true }, async (m) => { viu++; if (m === 'getTokenSupply') return { value: { uiAmount: 1e9 } }; if (m === 'getSignaturesForAddress') return [{ signature: 's', blockTime: 1 }]; if (m === 'getTransaction') return { blockTime: 1, transaction: { message: { accountKeys: [{ pubkey: 'DEV', signer: true }], instructions: [] } }, meta: { preBalances: [1], postBalances: [1], preTokenBalances: [], postTokenBalances: [] } }; if (m === 'getTokenAccountsByOwner') return { value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: 2e7 } } } } } }] }; return null; }); assert.equal(r.rede.agoraPct, 2, 'lê pelo caminho com reservas'); assert.ok(viu >= 4); } finally { globalThis.fetch = f0; } }
  const PISO = { ...Q.P, paraPct: 0 }, F = {}, SP = { freio: { desde: 1, parou: T, baixo: T } }; assert.equal(Q.freio(SP, 12, 1, T), 'ok', '31/12: sem piso, e a pausa antiga cai'); assert.equal(SP.freio.parou, undefined); assert.equal(Q.freio(F, 5, 1, T, PISO), 'deposito', 'sem depósito não trava'); assert.equal(Q.freio(F, 50, 1, T, PISO), 'ok'); assert.equal(Q.freio(F, 49.9, 1, T, PISO), 'espera', '31/12: a pausa é em US$ 50'); assert.equal(Q.freio(F, 52, 1, T + 9000, PISO), 'ok', 'uma leitura ruim não para'); Q.freio(F, 49.9, 1, T, PISO); assert.equal(Q.freio(F, 49.9, 1, T + 61000, PISO), 'parou'); assert.equal(Q.freio(F, 60, 1, T + 99000, PISO), 'parou', 'fica parado até ela religar'); assert.equal(Q.freio(F, 50, 2, T + 99000, PISO), 'ok');
  const real = Date.now; try {
    const queda = [[1, 2], [2, 1.7], [1.7, 1.4], [1.4, 1.6]]; let vigx = {}, agora = T + 5000, cart = [], sold = {}, avisos = [], compras = [], pf = { name: 'jeito', compra: true, desde: 1 }, info = { [W]: i0 }, serie = queda, falha = null, dev = { ok: true, dev: 0 }, forma = 1000; const bom = { px: 1.7e-5, mcap: 17000, nC: 30, nV: 10, entrou: 900, saiu: 300 }; let tk = { ...bom }; Date.now = () => agora;
    const d = { log() {}, esperaDev: true, salvar() {}, avisar: async (x) => avisos.push(x.titulo), perfil: async () => ({ ...pf, at: agora }), carteira: async () => cart, solUsd: async () => 100, saldo: async () => 0.65 - compras.reduce((s, x) => s + x[1], 0), vigia: async () => ({ sold, vivo: agora, ...vigx }), candidatas: async () => new Map(Object.keys(info).map((m) => [m, { de: 'seguida', pes: 1 }])), infos: async (L) => Object.fromEntries(L.filter((m) => info[m]).map((m) => [m, info[m]])), precos: async (L) => Object.fromEntries(L.map((m) => [m, tk.px])), velas: async () => { const m0 = Math.floor(agora / 60000) * 60000; return [...vela(serie, m0), [m0, 1.6e-5, 1.7e-5, 1.6e-5, 1.7e-5, forma]]; }, dev: async () => dev, agora: async () => tk, comprar: async (m, sol) => { if (falha) throw new Error(falha); compras.push([m, sol]); cart = [...cart, { mint: m, amount: (sol * 100) / tk.px }]; return { sig: 's' + compras.length }; } }, E = {}, v = () => Q.volta(E, d, Q.P, agora), g = () => Q.gatilho(E, d, Q.P, agora), min = async (vezes = 2) => { agora = Math.floor(agora / 60000) * 60000 + 65000; await v(); for (let k = 0; k < vezes; k++) { agora += 3000; await g(); } };
    pf.name = 'radar'; await min(); pf.name = 'jeito'; pf.compra = false; await min(); assert.equal(compras.length, 0, 'outro perfil ou Compra auto desligada: não compra'); pf.compra = true;
    { // 31/12: compra desligada = simulação com as mesmas regras, sem nunca chegar na compra de verdade
      const N = await import('./ensaio.mjs'), S = {}, cS = { ...Q.P, usd: 5, usdAlto: 0 }, av = [], dS = N.ligacoes(S, d, () => {}), ciclo = async () => { agora = Math.floor(agora / 60000) * 60000 + 65000; await Q.volta(S, dS, cS, agora); for (let k = 0; k < 2; k++) { agora += 3000; await Q.gatilho(S, dS, cS, agora); } }, ve = (x) => { tk.px = 1.7e-5 * x; agora += 3000; return N.olhar(S, dS, async (y) => av.push(y), () => {}, agora); };
      assert.equal(N.desligado({ name: 'jeito', compra: false }), true); assert.equal(N.desligado({ name: 'radar', compra: true }), true); assert.equal(N.desligado({ name: 'jeito', compra: true }), false); assert.equal(N.desligado({}), false, 'sem ler o perfil não começa'); assert.ok(N.comecar(S, {}, agora)); assert.ok(!N.comecar(S, {}, agora));
      await ciclo(); assert.equal(compras.length, 0, 'a simulação nunca compra de verdade'); assert.equal(avisos.length, 0); assert.equal(N.abertas(S).length, 1); assert.equal(S.compras[0].usd, 5, 'sempre US$ 5');
      await ve(2.05); assert.equal(S.compras[0].meia, 100); await ve(1.5); assert.equal(S.compras[0].r, 71.5, 'metade em +100%, resto no stop móvel, menos as taxas'); tk.px = 1.7e-5; await ciclo(); await ve(0.84); assert.equal(S.compras[1].r, -19.5); await ve(1); await ciclo(); assert.equal(S.compras[2].vez, 3); await ve(1.3); await ve(1.1); assert.equal(S.compras[2].r, undefined, 'em +30% o stop fica em +5%: +10% ainda não vende'); await ve(1.6); await ve(1.1); assert.equal(S.compras[2].r, 6.5);
      assert.equal(av.length, 0); const soma = async (L) => { for (const x of L) { S.compras.push({ mint: W, symbol: 'Z', ok: true, at: agora, px: 1.7e-5, usd: 5 }); await ve(1); await ve(x); if (N.abertas(S).length) { await ve(1.1); } } };
      await soma([1.6]); assert.equal(av.length, 1, '3 ganhos nas últimas 5'); assert.match(av[0].titulo, /3 ganhos em 4/); assert.match(av[0].texto, /segue desligada/); await soma([1.6]); assert.equal(av.length, 1, 'não repete'); await soma([0.8, 0.8, 0.8]); await soma([1.6]); assert.equal(av.length, 1); await soma([1.6, 1.6]); assert.equal(av.length, 2, 'melhorou de novo: avisa de novo'); assert.match(av[1].titulo, /seguidos/);
      assert.equal(N.paraPainel(S).n, 11); { const m = { px: 1, at: 0 }; assert.equal(N.passo(m, 0, 1000), null); assert.ok(N.passo(m, 0, 12 * 60000)); assert.equal(m.r, -100); } assert.ok(N.parar(S, agora)); assert.equal(compras.length, 0); tk = { ...bom }; }
    { // 31/12 23:57: teste só com as carteiras escolhidas: US$ fixo, para na quantidade, e volta ao normal
      const FT = await import('./fontes-teste.mjs'), tc = { ligado: true, usd: 1, compras: 2, desde: 5, carteiras: [{ endereco: 'AAA1', nome: 'AAA' }, { endereco: 'BBB1', nome: 'BBB' }] }, base = { ...Q.P, teste: tc }, cT = FT.aplicar(base, null), cN = FT.aplicar(base, { modo: 'todas', at: 9 }), av = [], X = { compras: [], provado: 1 }, feitos = []; let qm = ['OUTRA1'], cartX = [], soldX = {};
      assert.deepEqual([cT.usd, cT.usdAlto, cN.usd, cN.teste], [1, 0, Q.P.usd, null]); assert.equal(FT.aplicar({ ...base, teste: { ...tc, ligado: false } }, null).teste, null); assert.equal(FT.aplicar(base, { modo: 'teste', at: 9 }).teste.desde, 9); assert.equal(FT.aplicar(Q.P, { modo: 'teste', at: 9 }).teste, null, 'sem teste no config é o normal');
      const dX = { ...d, avisar: async (x) => av.push(x), carteira: async () => cartX, saldo: async () => 0.65, vigia: async () => ({ sold: soldX, vivo: agora }), candidatas: async () => new Map([[W, { de: 'analise', quem: qm }]]), comprar: async (m, sol) => { feitos.push(sol); cartX = [{ mint: m, amount: 1 }]; return { sig: 'x' }; } }, ciclo = async (c) => { agora = Math.floor(agora / 60000) * 60000 + 65000; await Q.volta(X, dX, c, agora); for (let k = 0; k < 2; k++) { agora += 3000; await Q.gatilho(X, dX, c, agora); } }, vende = async (out) => { soldX = { [W]: { ok: true, at: agora, outSol: out, why: 'z' } }; cartX = []; const s0 = serie; serie = [[1, 2], [2, 2.1]]; await ciclo(cT); await ciclo(cT); serie = s0; };
      X.provadoAnalise = 1; await ciclo(cT); assert.equal(feitos.length, 0, 'moeda de outra carteira não entra no teste'); qm = ['OUTRA1', 'BBB1']; await ciclo(cT); assert.deepEqual(feitos, [0.01], 'US$ 1 mesmo com o robô já testado'); assert.deepEqual(X.compras[0].teste, ['BBB']); assert.match(av[0].texto, /1 de 2: quem trouxe foi BBB/); assert.equal(av.length, 1, 'não avisa troca de valor');
      await vende(0.012); assert.equal(X.compras[0].r, 20); await ciclo(cT); assert.equal(feitos.length, 2); await vende(0.005); assert.match(av.at(-1).titulo, /2 compras feitas/); assert.match(av.at(-1).texto, /^1 de 2 no lucro, -US\$ 0,30\. Por carteira: BBB: 1 de 2\./); const q = av.length; await ciclo(cT); assert.deepEqual([feitos.length, av.length], [2, q], 'acabou: não compra e não repete o aviso');
      assert.deepEqual(Q.paraPainel(X, agora, cT).fontes, { modo: 'teste', nomes: ['AAA', 'BBB'], usd: 1, compras: 2, feitas: 2, fechadas: 2, lucro: 1, somaUsd: -0.3 }); qm = ['OUTRA1']; await ciclo(cN); assert.equal(feitos[2], 0.05, 'Todas: volta ao normal dela'); assert.equal(Q.paraPainel(X, agora, cN).fontes.modo, 'todas'); assert.equal(compras.length, 0);
      const fsx = await import('node:fs'), osx = await import('node:os'), px0 = process.env.FARO_PUSH_DIR, dd = fsx.mkdtempSync((await import('node:path')).join(osx.tmpdir(), 'fontes-')); process.env.FARO_PUSH_DIR = dd; try { assert.equal(FT.lerModo(), null); assert.throws(() => FT.salvarModo('x')); FT.salvarModo('teste', 7); assert.deepEqual(FT.salvarModo('teste', 8), { modo: 'teste', at: 7 }); FT.salvarModo('todas', 9); assert.deepEqual(FT.lerModo(), { modo: 'todas', at: 9 }); } finally { if (px0 === undefined) delete process.env.FARO_PUSH_DIR; else process.env.FARO_PUSH_DIR = px0; }
      tk = { ...bom }; avisos = []; console.log('Teste das carteiras escolhidas: ok'); }
    { d.mesmoNome = async () => 'FINE'; tk = { ...bom }; E.barradas = []; await min(); assert.equal(compras.length, 0, 'mesmo nome não compra'); assert.match(E.barradas.at(-1).por, /você já tem outra FINE/); delete d.mesmoNome; E.barradas = []; }
    for (const [muda, por] of [[{ px: 1.61e-5 }, null], [{ px: 0.9e-5 }, null], [{ px: 2.2e-5 }, /já correu/], [{ mcap: 4000 }, /5 mil/], [{ nC: 3, nV: 1 }, /poucas compras/], [{ nC: 10, nV: 12 }, /10 compras x 12/], [{ saiu: 950 }, /saindo mais dinheiro/]]) { tk = { ...bom, ...muda }; E.barradas = []; await min(); assert.equal(compras.length, 0); if (por) assert.match(E.barradas.at(-1).por, por); else assert.equal(E.barradas.length, 0); }
    { const v0 = d.velas; d.velas = async () => { const L = await v0(), u = L.at(-2); u[2] = u[4] + (u[4] - u[3]); u[5] = 1e6; return L; }; E.barradas = []; tk = { ...bom }; await min(); assert.match(E.barradas.at(-1).por, /^a 1ª verde recuou: \d+% dela é pavio em cima, com volume alto$/); assert.equal(Object.keys(E.arm).length, 0); E.barradas = []; E.vela = {}; d.velas = async () => { const L = await v0(), u = L.at(-2); u[2] = u[4] + 1.8 * (u[4] - u[3]); u[5] = 0.01; return L; }; await min(); assert.match(E.barradas.at(-1).por, /^a 1ª verde recuou: 64% dela é pavio em cima$/, '02/01 01:03: acima de 60% barra mesmo com volume fraco'); assert.equal(Object.keys(E.arm).length, 0); E.barradas = []; E.vela = {}; d.velas = async () => { const L = await v0(), u = L.at(-2); u[2] = u[4] + (u[4] - u[3]); u[5] = 0.01; return L; }; await min(); assert.ok(!E.barradas.some((z) => /1ª verde recuou/.test(z.por)), 'pavio com volume fraco não barra'); assert.equal(Object.keys(E.arm).length + compras.length, 1, 'e a compra fica armada'); E.arm = {}; compras.length = 0; d.velas = v0; E.barradas = []; }
    tk = { ...bom }; forma = 20; await min(); assert.match(E.barradas.at(-1).por, /volume/); forma = 1000; await min(1); assert.equal(compras.length, 0, 'uma leitura só não basta'); serie = [[3, 4], [4, 2.4], [2.4, 1.7], [1.7, 1.75]]; E.barradas = []; tk.px = 1.8e-5; await min(); assert.match(E.barradas.at(-1).por, /abaixo do nascimento/); serie = [...queda, [1.6, 1.65]]; await min(); assert.equal(compras.length, 0, '2ª já fechada: passou a hora'); serie = queda; tk.px = 1.7e-5; dev = { espera: 'x' }; E.dev = {}; await min(); assert.match(E.barradas.at(-1).por, /x/); dev = { ok: true }; E.dev = {};
    for (const v of [{ vivo: 0 }, { cego: { x: agora } }, { retry: { x: 3 }, retryAt: { x: agora } }]) { vigx = typeof v.vivo === 'number' ? v : { cego: v.cego && { x: agora + 60000 }, retry: v.retry, retryAt: { x: agora + 60000 } }; await min(); assert.equal(compras.length, 0, 'sem vigia boa não compra'); } vigx = {}; avisos = [];
    await min(); assert.deepEqual(compras, [[W, 0.01]], 'a primeira é de US$ 1'); assert.match(avisos[0], /comprou ABC/); await g(); await min(); assert.equal(compras.length, 1, 'não repete a aberta');
    info.OUTRA = { ...i0, symbol: 'DEF' }; await min(); assert.equal(compras.length, 1, 'no teste, uma por vez'); assert.match(E.barradas.at(-1).por, /teste/);
    sold = { [W]: { ok: true, at: agora, outSol: 0.012, why: 'stop móvel' } }; cart = []; serie = [[1, 2], [2, 2.1]]; await min(); await min(); assert.equal(E.compras[0].r, 20); assert.ok(E.provado); assert.ok(avisos.some((x) => /teste completo/.test(x)));
    serie = queda; delete info.OUTRA; tk = { ...bom, saiu: 5000 }; await min(); assert.equal(compras.length, 1, 'saindo dinheiro não entra de novo'); tk = { ...bom }; await min(); assert.deepEqual(compras[1], [W, 0.05], 'entrando dinheiro, entra de novo, com US$ 5'); assert.equal(E.compras.at(-1).vez, 2);
    { const keep = [info, serie, d.candidatas, compras.length, E.compras.length, cart]; info = { AN1: { ...i0, symbol: 'AN1' }, AN2: { ...i0, symbol: 'AN2' } }; d.candidatas = async () => new Map([['AN1', { de: 'analise' }], ['AN2', { de: 'analise' }]]); E.compras.forEach((x) => { x.fim ||= agora; }); cart = []; await min(); // 31/12: fonte Análise
      assert.deepEqual([compras.length - keep[3], compras.at(-1)[1], E.compras.at(-1).de, E.daAnalise], [1, 0.01, 'analise', 2], 'Análise: 1ª de US$ 1 e uma por vez'); const t0 = compras.at(-1)[0]; sold = { ...sold, [t0]: { ok: true, at: agora, outSol: 0.0003, why: 'stop' } }; cart = []; serie = [[1, 2], [2, 2.1]]; await min(); await min(); assert.ok(!E.provadoAnalise, 'VIGGO: teste que desabou não vale'); assert.ok(E.compras.at(-1).golpe); E.compras.at(-1).provaAnalise = true; E.provadoAnalise = 1; await min(); assert.ok(!E.provadoAnalise, 'e desfaz se já tinha valido'); serie = queda; delete sold[t0]; await min(); assert.equal(compras.at(-1)[1], 0.01, 'a próxima segue em US$ 1'); const t1 = compras.at(-1)[0]; sold = { ...sold, [t1]: { ok: true, at: agora, outSol: 0.009, why: 'stop' } }; cart = []; serie = [[1, 2], [2, 2.1]]; await min(); await min(); assert.ok(E.provadoAnalise); assert.ok(avisos.some((x) => /Teste da Análise completo/.test(x)));
      serie = queda; await min(); assert.equal(compras.at(-1)[1], 0.05, 'depois do teste, valor cheio'); { const V = Q.valorCompra; assert.deepEqual([V({ banca: 99.99 }, Q.P), V({ banca: 100 }, Q.P), V({}, Q.P)], [5, 10, 5], 'US$ 10 só com a banca em US$ 100'); const n0 = compras.length, sd = d.saldo, cd = d.candidatas, inf = info; d.saldo = async () => 1.2; info = { AL1: { ...i0, symbol: 'AL1' } }; d.candidatas = async () => new Map([['AL1', { de: 'seguida' }]]); await min(); assert.deepEqual([compras.length - n0, compras.at(-1)[1], Q.paraPainel(E, agora).usd], [1, 0.1, 10], 'banca acima de US$ 100: compra de US$ 10'); assert.ok(avisos.some((x) => /US\$ 10 por compra/.test(x))); d.saldo = sd; info = {}; await min(); assert.equal(Q.paraPainel(E, agora).usd, 5, 'caiu de US$ 100: volta para US$ 5'); info = inf; d.candidatas = cd; } [info, serie, d.candidatas] = keep; compras.length = keep[3]; E.compras.length = keep[4]; cart = keep[5]; E.fora = {}; E.arm = {}; }
    { const antes = compras.length, por = E.compras[0].por; E.compras.forEach((x) => { x.fim ||= agora; }); cart = []; E.compras[0].por = 'perigo nos donos: nota do raio-x 30'; await min(); assert.equal(compras.length, antes, 'vendeu por problema nos donos: não entra de novo'); assert.equal(E.porque['vendida por perigo nos donos'], 1); E.compras[0].por = por; }
    info = { N: { ...i0, symbol: 'N' } }; serie = [[1, 2], [2, 0.7], [0.7, 0.8]]; await min(); assert.match(E.fora.N.por, /60%/); serie = queda; await min(); assert.equal(compras.length, 2, 'quem caiu mais de 60% não volta');
    { // 02/01 00:20 (Bloodchain): caiu mais de 60% e reagiu: US$ 1, em Segurar até +50%, uma vez por moeda
      const X = { provado: 1, provadoAnalise: 1, provadoBoa: 1 }, seg = {}, feitos = []; let cx = [], so = {}, m5 = -3, fa = null, sr = [[1, 2], [2, 0.7], [0.7, 0.9], [0.9, 0.75], [0.75, 0.85]]; const t0 = agora;
      const dx = { ...d, carteira: async () => cx, saldo: async () => 1, vigia: async () => ({ sold: so, vivo: agora }), candidatas: async () => new Map([['V', { de: 'seguida' }]]), infos: async () => ({ V: { ...i0, symbol: 'V' } }), velas: async () => { const m0 = Math.floor(agora / 60000) * 60000; return [...vela(sr, m0), [m0, 0.85e-5, 0.9e-5, 0.85e-5, 0.9e-5, 1000]]; }, agora: async () => ({ ...bom, px: 0.9e-5, mcap: 9000, m5 }),
        segurar: async (m, x) => { if (x == null) delete seg[m]; else seg[m] = x; }, comprar: async (m, sol) => { assert.equal(seg[m], 50, 'marca o Segurar antes de comprar'); if (fa) throw new Error(fa); feitos.push(sol); cx = [{ mint: m, amount: 1 }]; return { sig: 'v' }; } };
      const ci = async (D = dx) => { agora = Math.floor(agora / 60000) * 60000 + 65000; await Q.volta(X, D, Q.P, agora); for (let k = 0; k < 2; k++) { agora += 3000; await Q.gatilho(X, D, Q.P, agora); } };
      sr = sr.map(([x, y]) => [x * 1, y * 1]); const nasc = sr[0][0]; sr[0][0] = 0.5; await ci(); assert.ok(X.caiu.V && !X.fora.V); assert.equal(feitos.length, 0); assert.match(X.barradas.at(-1).por, /ainda não está subindo/);
      m5 = 8; fa = 'Jupiter sem rota'; await ci(); assert.equal(seg.V, undefined, 'compra falhou: tira o Segurar'); fa = null; await ci(); assert.deepEqual([feitos, seg.V, X.compras.at(-1).volta], [[0.01], 50, true]);
      so = { V: { ok: true, at: agora + 1000, outSol: 0.016, why: 'stop móvel' } }; cx = []; await ci(); await ci(); assert.equal(X.compras[0].r, 60); assert.equal(seg.V, undefined, 'vendeu: a marca sai'); await ci(); assert.equal(feitos.length, 1, 'uma vez por moeda'); assert.equal(X.porque['caíram mais de 60%'], 1);
      assert.equal(Q.donoDoGrupo([{ owner: 'a' }, { owner: 'b' }], [{ nome: 'Outro', carteiras: ['a'] }, { nome: 'Grupo B', bloqueia: true, carteiras: [{ endereco: 'b' }] }]), 'Grupo B'); assert.equal(Q.donoDoGrupo([{ owner: 'a' }], [{ nome: 'Outro', carteiras: ['a'] }]), null);
      { // 00:46: de 25% a 40% acima da 1ª verde entra com US$ 1; acima disso não; sem d.segurar (simulação) o limite segue 25%
        const cz = [], sg = {}, novoE = () => ({ on: true, estado: 'ok', provado: 1, provadoAnalise: 1, provadoBoa: 1, caixa: { solUsd: 100, saldo: 5 }, compras: [], dev: { Z: { ok: true } }, arm: { Z: { min: Math.floor(agora / 60000), topo1: 1e-5, nasc: 1e-6, med: 10, queda: 30, x: { m: 'Z', vez: 0, de: 'seguida', i: { ...i0, symbol: 'Z' } } } } }); let pz = 1.33e-5;
        const dz = { ...d, vigia: async () => ({ vivo: agora }), velas: async () => [[Math.floor(agora / 60000) * 60000, 1e-5, pz, 1e-5, pz, 1000]], agora: async () => ({ ...bom, px: pz }), segurar: async (m, x, st) => { sg[m] = [x, st]; }, comprar: async (m, sol, t) => { cz.push([sol, +(t.sol * 100 * 1e5).toFixed(2)]); return { sig: 'z' }; } }, vai = async (D, Z) => { for (let k = 0; k < 2; k++) { agora += 3000; await Q.gatilho(Z, D, Q.P, agora); } return Z; };
        agora = Math.floor(agora / 60000) * 60000 + 65000; const z1 = await vai(dz, novoE()); assert.deepEqual([cz, sg.Z, z1.compras[0].correu], [[[0.01, 1.4]], [50, 40], true]); pz = 1.45e-5; const z2 = await vai(dz, novoE()); assert.equal(cz.length, 1); assert.match(z2.barradas[0].por, /já correu/); pz = 1.33e-5; const z3 = await vai({ ...dz, segurar: undefined }, novoE()); assert.equal(cz.length, 1); assert.match(z3.barradas[0].por, /já correu/);
        const z4 = novoE(); z4.compras = Array.from({ length: 10 }, (_, k) => ({ mint: `k${k}`, ok: true, correu: true, fim: 1 })); await vai(dz, z4); assert.equal(cz.length, 1, 'no máximo 10'); pz = 1.1e-5; await vai(dz, novoE()); assert.equal(cz.length, 2); assert.ok(cz[1][0] > 0.01, 'abaixo de 25% segue a compra normal'); }
      { const M = await import('./manual.mjs'), T1 = 1798860000000, o = (x) => ({ compraAt: T1, custo: 1.1, now: T1 + 5000, ...x }); assert.deepEqual([M.umDolar(undefined, o()), M.umDolar(undefined, o({ custo: 2 })), M.umDolar(undefined, o({ now: T1 + 700000 })), M.umDolar(undefined, o({ parcial: true })), M.umDolar(undefined, o({ custo: 0 }))], ['marcar', null, null, null, null]);
        assert.deepEqual([M.umDolar({ alvoPct: 150, at: T1 - 9e6 }, o()), M.umDolar({ alvoPct: 0, at: T1 - 9e6 }, o()), M.umDolar({ alvoPct: 0, at: T1 + 1000 }, o())], [null, 'marcar', null], 'a escolha dela vale'); const v = { alvoPct: 50, origem: 'volta', at: T1 - 9e6 }; assert.deepEqual([M.umDolar(v, o()), M.umDolar(v, o({ custo: 5 })), M.umDolar({ ...v, at: T1 }, o())], ['marcar', 'tirar', null]); assert.equal(M.umDolar({ alvoPct: 1000, origem: 'onda', at: T1 }, o()), null); assert.equal(M.segurarDe({ mint: 'x' }, { x: { ...v, stopPct: 40 } }).stopPct, 40); console.log('Teste de toda compra de US$ 1: ok'); }
      { // 01:11 (SYMBIOSIS e Bloodchain): primeiros 30 min e no máximo 1 pico
        const ve = (L, passo = 1) => L.map(([o, c], k) => [k * passo * 60000, o, Math.max(o, c), Math.min(o, c), c, 100]), clot = ve([[2.6, 7.9], [7.9, 10.2], [10.2, 10.6], [10.6, 13.2], [13.2, 5.2], [5.2, 5.4], [5.4, 8.4], [8.4, 13.6], [13.6, 13.4], [13.4, 9.2], [9.2, 8.8], [8.8, 7.3], [7.3, 5.8], [5.8, 6.3], [6.3, 7]]);
        const symb = ve([[1.7, 4], [4, 3.4], [3.4, 5.9], [5.9, 8.3], [8.3, 10.7], [10.7, 17.7], [17.7, 15.2], [15.2, 11.2], [11.2, 18.6], [18.6, 15.8], [15.8, 29], [29, 14], [14, 16.6], [16.6, 26.5], [26.5, 14.9], [14.9, 8.7], [8.7, 6.3], [6.3, 6.2], [6.2, 7.4]], 5);
        assert.deepEqual([Q.contarPicos(clot), Q.contarPicos(symb)], [1, 2]);
        assert.ok(Q.golpeNaVolta({ env: { A: 1 } }, 'A') && Q.golpeNaVolta({ nota: { A: { env: true } } }, 'A') && Q.golpeNaVolta({ dev: { A: { ok: true, golpe: 'x' } } }, 'A')); assert.equal(Q.golpeNaVolta({ dev: { A: { ok: true } } }, 'A'), null);
        assert.ok(Q.julgarDev({ estado: 'ok' }, { alto: ['dev já lançou 5 moeda(s) que morreram'], risco: [], rede: { agoraPct: 0 }, lpTravadaPct: 100 }, i0, Q.P, true).golpe); assert.equal(Q.julgarDev({ estado: 'ok' }, { alto: [], risco: [], rede: { agoraPct: 0 }, lpTravadaPct: 100 }, i0).golpe, undefined);
        const feito = [], pz2 = 1.1e-5, mk = (picos, golpe) => ({ on: true, estado: 'ok', provado: 1, provadoAnalise: 1, provadoBoa: 1, caiu: { Z: { at: 1 } }, caixa: { solUsd: 100, saldo: 5 }, compras: [], dev: { Z: { ok: true, ...(golpe ? { golpe } : {}) } }, arm: { Z: { min: Math.floor(agora / 60000), topo1: 1e-5, nasc: 1e-6, med: 10, queda: 70, x: { m: 'Z', vez: 0, de: 'seguida', volta: true, picos, i: { ...i0, symbol: 'Z' } } } } }), dq = { ...d, vigia: async () => ({ vivo: agora }), velas: async () => [[Math.floor(agora / 60000) * 60000, 1e-5, pz2, 1e-5, pz2, 1000]], agora: async () => ({ ...bom, px: pz2, m5: 5 }), segurar: async () => {}, comprar: async (m) => { feito.push(m); return { sig: 'q' }; } };
        const t1 = agora; for (const [pi, g, q] of [[2, 'dev já lançou', 0], [2, null, 1], [1, 'dev já lançou', 2]]) { agora = Math.floor(agora / 60000) * 60000 + 65000; const Z = mk(pi, g); for (let k = 0; k < 2; k++) { agora += 3000; await Q.gatilho(Z, dq, Q.P, agora); } assert.equal(feito.length, q, `${pi} picos, ${g}`); if (!q) assert.ok(Z.caiu.Z.fim); } agora = t1; }
      { // 02/01 06:53: velas vermelhas seguidas
        const vv = (L) => L.map(([o, c], k) => [k * 60000, o, Math.max(o, c), Math.min(o, c), c]), q5 = vv([[5, 4], [4, 6], [6, 5.9], [5.9, 5.8], [5.8, 5.7], [5.7, 5.6], [5.6, 5.5]]); assert.equal(Q.vermelhasVende(q5, 0, 5, 7 * 60000), 5); assert.equal(Q.vermelhasVende(q5, 0, 5, 7 * 60000 - 1), 0, 'a vela aberta não conta'); assert.equal(Q.vermelhasVende(q5, 150000, 5, 7 * 60000), 0, 'só as que abriram depois da compra'); assert.equal(Q.vermelhasVende(q5, 0, 0, 7 * 60000), 0);
        { // SliTaz, 02/01: candles de verdade das 06:42 às 06:56. Comprada às 06:28, sairia às 06:48 (5ª vermelha, a 13,72) em vez de no stop (12,2); e a 2ª compra, às 06:57, depois de estabilizar, continua liberada
          const C = [17.18, 16.397, 16.101, 16.294, 15.948, 15.252, 15.031, 14.533, 13.72, 13.714, 12.553, 12.289, 12.244, 12.094, 11.932, 12.264, 12.036, 12.159], V = C.slice(1).map((c, k) => [k * 60000, C[k], Math.max(c, C[k]), Math.min(c, C[k]), c]), sq = (await import('./meu-jeito.mjs')).sequencias(V);
          assert.equal(sq.findIndex((x) => x >= 5), 7); assert.equal(V[7][4], 13.72); assert.equal(Q.vermelhasVende(V.slice(0, 8), 0, 5, 8 * 60000), 5); assert.equal(sq.at(-2), 1, 'estabilizou: a entrada das 06:57 passa'); }
        const YV = { provado: 1, provadoAnalise: 1, provadoBoa: 1 }, sr0 = sr, so0 = so, cx0 = cx, n0 = feitos.length; so = {}; cx = []; const cv = async () => { agora = Math.floor(agora / 60000) * 60000 + 65000; await Q.volta(YV, { ...dx, candidatas: async () => new Map([['V', { de: 'seguida' }]]) }, Q.P, agora); };
        sr = [[0.5, 1.6], [1.6, 1.5], [1.5, 1.4], [1.4, 1.3], [1.3, 1.2], [1.2, 1.1], [1.1, 1.2]]; await cv(); await cv(); assert.ok((YV.barradas || []).some((z) => /5 velas vermelhas seguidas/.test(z.por)), JSON.stringify(YV.barradas)); assert.deepEqual(YV.arm || {}, {}); assert.equal(feitos.length, n0); sr = sr0; so = so0; cx = cx0; }
      { // 00:25: dono de golpe antigo não barra nestas, e segue barrando nas normais
        const PE = { ...Q.P, caiuVolta: { ...Q.P.caiuVolta, comEnvolvido: true } }, Y = { provado: 1, provadoAnalise: 1, provadoBoa: 1 }, so0 = so, sr0 = sr, pd = []; so = {}; cx = []; feitos.length = 0; const ENV = { nunca: 'lista negra: Envolvido em moeda que nasceu e morreu entre os donos (EaaCfV..., 1.5%)' }, dy = { ...dx, dev: async (m, i, l, vt) => { pd.push(vt); return vt ? { ok: true, dev: 0 } : ENV; }, nota: async () => ({ nota: 70, env: true }) };
        const cy = async () => { agora = Math.floor(agora / 60000) * 60000 + 65000; await Q.volta(Y, dy, PE, agora); await Q.volta(Y, dy, PE, agora + 1); for (let k = 0; k < 3; k++) { agora += 3000; await Q.gatilho(Y, dy, PE, agora); await new Promise((ok) => setTimeout(ok, 2)); } };
        sr = [[0.5, 1.2], [1.2, 1], [1, 0.8], [0.8, 0.85]]; await cy(); assert.ok(Y.env.V && !Y.fora.V); await cy(); assert.equal(feitos.length, 0, 'na regra normal segue barrada'); assert.deepEqual(Y.arm, {});
        sr = sr0; await cy(); await cy(); assert.equal(feitos.length, 1, 'caiu 60% e reagiu: entra'); { const Z = { env: { K: { at: agora } } }; await Q.volta(Z, dy, Q.P, agora); assert.ok(!Z.env.K && Z.fora.K, '02/01 06:50: desligado, não compra nem nas de US$ 1'); } assert.equal(pd.at(-1), true); assert.deepEqual([Q.soEnvolvido('lista negra entre os donos: 2 carteiras de despejo de golpes anteriores (MiaoMiao)'), Q.soEnvolvido(ENV.nunca)], [false, true]); so = so0; cx = []; feitos.length = 1; for (const k of Object.keys(seg)) delete seg[k]; }
      X.compras = Array.from({ length: 10 }, (_, k) => ({ mint: `z${k}`, ok: true, volta: true, usd: 1, r: 1, fim: 1, at: 1 })); const av = avisos.length; await ci(); assert.equal(feitos.length, 1, 'no máximo 10'); assert.equal(avisos.slice(av).filter((x) => /caíram 60%/.test(x)).length, 1); await ci(); assert.equal(avisos.slice(av).filter((x) => /caíram 60%/.test(x)).length, 1);
      const w = (await import('node:fs')).readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'), k1 = w.indexOf("SEGt.origem === 'volta'"); assert.ok(k1 > 0 && k1 < w.indexOf("bateu o alvo do modo Segurar: +"), 'solta antes de vender no alvo'); assert.ok(nasc); agora = t0; console.log('Teste da que caiu 60% e reagiu (US$ 1): ok');
    }
  { const com = { alto: ['lista negra entre os donos: 1 carteira de despejo de golpes anteriores (SHEEP) com 2,5% desta moeda'], risco: [], rede: { agoraPct: 0 } }, L = new Map(); let certo = null, n = null; const f = { olhar: async () => ({ ...com, alto: L.size ? [] : com.alto }), agora: async () => 0, donos: async (c) => { certo = c; if (n === 'erro') throw new Error('sem leitura dos donos'); return n; } };
    await Q.lerDev(L, 'h', f, T); n = 'erro'; await assert.rejects(Q.lerDev(L, 'h', f, T + 6 * 60000), /donos/, 'RugCheck falhou: não libera'); assert.equal(certo, true); await assert.rejects(Q.lerDev(L, 'h', f, T + 40 * 60000), /donos/, 'nem na leitura completa'); await assert.rejects(Q.lerDev(L, 'nova', f, T), /donos/, 'moeda nova sem leitura dos donos: não compra'); n = null; assert.deepEqual((await Q.lerDev(L, 'h', f, T + 6 * 60000)).alto, [], 'leu e ela saiu: libera'); }
    info = { H: { ...i0, symbol: 'H' } }; dev = { nunca: 'lista negra entre os donos: 1 carteira (SHEEP) com 2,5%' }; await min(); assert.match(E.fora.H.por, /SHEEP/); dev = { ok: true, dev: 0 }; await min(); assert.equal(compras.length, 2, 'HANDS: antes de 5 min não confere de novo'); dev = { nunca: 'lista negra entre os donos: 1 carteira (SHEEP) com 2,5%' }; agora += 5 * 60000; await min(); assert.ok(E.fora.H, 'despejo ainda lá: segue fora'); assert.equal(compras.length, 2); E.compras.forEach((x) => { x.fim ||= agora; }); cart = []; dev = { ok: true, dev: 0, despejo: '1 carteira (SHEEP)' }; agora += 5 * 60000; await min(); assert.deepEqual([E.fora.H, compras.at(-1)[0], E.compras.at(-1).despejo], [undefined, 'H', '1 carteira (SHEEP)'], 'compra e guarda que tem despejo'); E.compras.pop(); cart = []; compras.pop();
    info = { K: { ...i0, symbol: 'K' } }; falha = 'Jupiter sem rota'; await min(); assert.equal(E.falhas.length, 1); assert.equal(E.compras.length, 2); falha = 'sem confirmação em 90 s'; await min(); assert.equal(E.compras.at(-1).duvida, falha, 'sem confirmação: vigia mesmo assim'); assert.ok(Q.conferirAbertas(E, new Set(), {}, agora + 91000).length === 0); const fx = Q.conferirAbertas(E, new Set(), {}, agora + 99000); assert.equal(fx.find((x) => x.mint === 'K').ok, false, 'não apareceu: descarta');
    const p = Q.paraPainel(E, agora); assert.equal(p.n, 1); assert.equal(p.limite, 0); assert.equal(p.usd, 5); assert.ok(!JSON.stringify(p).includes('"sig"'));
  } finally { Date.now = real; }
  { const A = await import('./api.mjs'), f0 = globalThis.fetch; let n = 0; globalThis.fetch = async () => { n++; return new Response('{"a":1}', { status: 200 }); }; try { await A.getRugReport('X1'); await A.getRugReport('X1'); assert.equal(n, 2, 'os outros sempre consultam'); A.rugGuardar(60000); await Promise.all([A.getRugReport('X2'), A.getRugReport('X2')]); await A.getRugReport('X2'); assert.equal(n, 3, 'o perfil consulta uma vez só'); } finally { A.rugGuardar(0); globalThis.fetch = f0; } }
  const { PROFILE_RE } = await import('./autobuy.mjs'); assert.equal(PROFILE_RE.exec('faro:perfil=jeito')?.[1], 'jeito');
  console.log('Teste do perfil Meu jeito: ok');
}

{ // 30/12: avisos repetidos da mesma compra ou venda viram uma linha só no sino
  const h = (await import('node:fs')).readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), bloco = h.slice(h.indexOf('// NT-JUNTA-INICIO'), h.indexOf('// NT-JUNTA-FIM'));
  const { junta } = new Function('INBOX', `${bloco}; return { junta: juntaLista };`)({ list: [] });
  const T = 1798662440000, m = 'ONE', S = '5yVyz98Cq8vCmPyuMBVvT8FGquLSCvZqHpRZZaVp1k4rPxSUsaqzSmeY7LeS74aicYVJFKMhvuzKuiibBavsmtLj', S2 = S.replace('5yV', '4yV'), B = S.replace('5yV', '3yV');
  const compra = (at, k) => ({ key: `srv:jeito-compra-${m}-${k}`, title: '🕯️ Perfil Kerah comprou ONEFOLD', body: 'US$ 5 durante a 2ª vela verde.', mint: m, at, read: true });
  const L = [compra(T, 1), { key: 'tx-' + B, sig: B, kind: 'compra', title: 'Compra confirmada: ONEFOLD', body: '238.382 ONEFOLD por 0,0848 SOL', sol: -0.0848, mint: m, at: T + 60000, read: false },
    { key: 'srv:venda-' + S, title: 'Robô vendeu: ONEFOLD', body: 'Vendeu 100% por 0.0746 SOL. Motivo: stop', mint: m, at: T + 90000, read: true }, { key: 'robo-ONE-vigia-1', title: 'Robô vendeu: ONEFOLD', body: 'Robô vendeu 100% por 0.0746 SOL. Motivo: stop', mint: m, at: T + 91000, read: false },
    { key: 'tx-' + S, sig: S, kind: 'venda', title: 'Venda confirmada: ONEFOLD', body: '238.382 ONEFOLD por 0,0746 SOL - toque para ver o motivo', sol: 0.0746, mint: m, at: T + 180000, read: false, res: { pnl: -0.6 } }];
  const r = junta(L.map((x) => ({ ...x })));
  if (r.length !== 2 || !/^Robô vendeu/.test(r[0].title) || !/^Vendeu 100%/.test(r[0].body) || r[0].sig !== S || r[0].res?.pnl !== -0.6 || !/Kerah comprou/.test(r[1].title) || r[1].sig !== B) throw new Error('avisos repetidos não juntaram: ' + JSON.stringify(r));
  if (junta(r.map((x) => ({ ...x }))).length !== 2) throw new Error('juntar de novo mudou a lista');
  // metade e resto, recompra logo depois e moedas diferentes continuam separadas
  const meia = junta([{ key: 'srv:jeito-metade-' + S, title: 'Robô vendeu metade: ONEFOLD', body: 'Vendeu metade por 0.0800 SOL.', mint: m, at: T }, { key: 'srv:venda-' + S2, title: 'Robô vendeu: ONEFOLD', body: 'Vendeu 100% por 0.0700 SOL.', mint: m, at: T + 17000 }, { key: 'tx-' + S2, sig: S2, title: 'Venda com lucro: ONEFOLD (+9%)', body: 'x por 0,07 SOL', sol: 0.07, mint: m, at: T + 40000 }]);
  if (meia.length !== 2) throw new Error('metade e resto se misturaram');
  if (junta([compra(T, 1), compra(T + 120000, 2)]).length !== 2) throw new Error('recompra sumiu');
  if (junta([compra(T, 1), { ...compra(T, 3), mint: 'OUTRA', key: 'tx-' + B }]).length !== 2) throw new Error('juntou moedas diferentes');
  if (junta([{ key: 'srv:seguida-x', title: '🕵️ 7kcA comprou ONEFOLD', body: '3 SOL', mint: m, at: T }, compra(T, 1)]).length !== 2) throw new Error('juntou a compra da carteira seguida com a dela');
  { // Marty: lida 8 min depois da compra e já vendida; CVVfXn: veio de graça
    const ar = new Function('INBOX', `${bloco}; return { ntArruma, deGraca, fresco };`)({ list: [] }), c = (o) => ({ key: 'tx-' + B, sig: B, kind: 'compra', title: 'Compra confirmada: Marty', body: '', mint: m, tokens: 157156, sol: -0.0825, txAt: T, at: T + 500000, read: false, ...o }), z = ar.ntArruma([c(), c({ sol: -0.00203928, tokens: 4114 }), c({ at: T + 5000 }), { key: 'srv:x', title: 'y', at: T }]);
    if (z.length !== 3 || z[0].at !== T || z[1].at !== T + 5000) throw new Error('hora do aviso: ' + JSON.stringify(z)); if (ar.deGraca({ tokens: -5, sol: 0 }) || !ar.fresco(Date.now() - 60000) || ar.fresco(Date.now() - 480000)) throw new Error('aviso fora de hora');
    const v = junta(ar.ntArruma([{ key: 'srv:venda-' + S, title: 'Robô vendeu: Marty', body: 'Vendeu 100% por 0.0566 SOL.', mint: m, at: T + 98000 }, c()])); if (!/^Robô vendeu/.test(v[0].title) || !/^Compra/.test(v[1].title)) throw new Error('a compra tem que ficar antes da venda'); }
  console.log('Teste dos avisos repetidos: ok');
}

{ // 30/12: preço do SOL no painel nunca vem de uma moeda só (US$ 62 apareceu como US$ 967)
  const h = (await import('node:fs')).readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), i = h.indexOf('  function solOk(x)'), bloco = h.slice(i, h.indexOf('  function positionCalc(', i));
  const f = (data, LIVE = { solUsd: 0 }) => new Function('data', 'LIVE', `${bloco}; return { ref: solRefP(), par: solPar };`)(data, LIVE), T = (q, u) => ({ priceUsd: u, priceNative: 1, quoteSymbol: q });
  const toks = { a: T(undefined, 940), b: T('SOL', 60.2), c: T('SOL', 60.3), d: T('SOL', 60.1), e: T('XYZ', 700) };
  if (f({ lastRun: { solUsd: 60.25 }, tokens: toks }).ref !== 60.25) throw new Error('preço do SOL do servidor não usado');
  const r = f({ tokens: toks }).ref; if (!(r > 59 && r < 61)) throw new Error('preço do SOL errado sem o servidor: ' + r);
  if (f({ tokens: { a: T(undefined, 940) } }).ref !== 0) throw new Error('uma moeda só não pode definir o preço do SOL');
  const p = f({ lastRun: { solUsd: 60.25 }, tokens: toks }).par; if (p(940) || !p(61)) throw new Error('par errado aceito');
  const { positionFrom } = await import('./analyze.mjs'), pos = positionFrom([{ tokens: 100, sol: -0.083, at: 1 }], 100, 0.0001, 0.094, 60.25);
  if (pos.solUsd !== 60.25) throw new Error('posição usou o preço do par: ' + pos.solUsd);
  console.log('Teste do preço do SOL no painel: ok');
}

{ // 30/12: sombra das saídas com as compras de verdade
  const { refazer } = await import('./sombra.mjs'), T = 1798660000000, v = (L) => L.map(([o, c], i) => [T + i * 15000, o, Math.max(o, c), Math.min(o, c), c, 100]);
  const velas = { a: v([[1, 1.25], [1.25, 1.08], [1.08, 1.6], [1.6, 1.9], [1.9, 1.3], [1.3, 1.3]]) }, C = [{ mint: 'a', symbol: 'A', ok: true, r: 5, usd: 5, px: 1, at: T, vez: 1 }, { mint: 'a', symbol: 'A', ok: true, r: -20, usd: 5, px: 1.08, at: T + 30000, vez: 2 }, { mint: 'b', symbol: 'B', ok: false, px: 1, at: T }];
  const r = refazer(C, velas, T + 90000); assert.equal(r.real.n, 2); assert.equal(r.real.usd, -0.75);
  assert.ok(r.por[0].s20x12 < 10 && r.por[0].s30x18 > 45, 'a folga maior segura a alta: ' + JSON.stringify(r)); assert.equal(r.S.s30x18.n, 1, 'com a moeda na mão, a recompra não conta');
  console.log('Teste da sombra das saídas: ok');
}

{ // 30/12: faixas do teste (queda, dinheiro no minuto, vez)
  const { faixas } = await import('./meu-jeito.mjs'), f = faixas([{ dia: 'x', v: { durante: [40, -21], duranteInfo: [[35, 3000, 15], [55, 500, 45]] } }, { dia: 'y', v: {} }]);
  assert.equal(f.todas.n, 2); assert.equal(f['queda50+'].media, -21); assert.equal(f['us2000-4000'].media, 40); assert.equal(f.vez2.n, 1); assert.equal(f['queda<50 e us800+'].lucro, 100); console.log('Teste das faixas: ok');
}

{ // 30/12: contingências (Jupiter, RugCheck, preço na blockchain, venda de reserva, vigia)
  const A = await import('./api.mjs'), Q = await import('./jeito.mjs'), { reservaRuim } = await import('./trader.mjs'), l0 = console.log; let ag = 1e12, rugVezes = 0, modo = 'cai'; const falas = []; console.log = (x) => falas.push(x);
  const o = { agora: () => ag, rug: async () => { rugVezes++; if (modo === 'cai') throw new Error('RugCheck 503'); return { topHolders: [{ owner: 'R', pct: 1 }] }; }, proprio: async () => ({ _proprio: true, topHolders: [{ owner: 'B', pct: 1 }] }) };
  for (let i = 0; i < 5; i++) assert.equal((await A.relatorioDonos('m', o)).topHolders[0].owner, 'B'); assert.equal(rugVezes, 3, 'depois de 3 falhas para de insistir por 1 min'); modo = 'volta'; assert.equal((await A.relatorioDonos('m', o))._proprio, true); ag += 61000; assert.equal((await A.relatorioDonos('m', o)).topHolders[0].owner, 'R', 'volta sozinho'); await A.relatorioDonos('m', o); console.log = l0;
  assert.ok(falas.some((x) => /RugCheck fora/.test(x)) && falas.some((x) => /RugCheck voltou/.test(x))); await assert.rejects(A.relatorioDonos('m', { ...o, rug: async () => ({ topHolders: [] }), proprio: async () => { throw new Error('rpc'); } }));
  const c = Buffer.alloc(49); c.writeBigUInt64LE(1000000000n * 1000000n, 8); c.writeBigUInt64LE(30n * 1000000000n, 16); assert.ok(Math.abs(A.precoCurva(c) - 3e-8) < 1e-12); c[48] = 1; assert.equal(A.precoCurva(c), null, 'curva completa: usa a pool'); const v = (n) => { const b = Buffer.alloc(165); b.writeBigUInt64LE(n, 64); return b; }; assert.ok(Math.abs(A.precoCofres(v(200000000n * 1000000n), v(80n * 1000000000n)) - 4e-7) < 1e-12);
  const T = 1e12; assert.match(Q.vigiaRuim({}, T), /sinal/); assert.match(Q.vigiaRuim({ vivo: T - 200000 }, T), /sinal/); assert.match(Q.vigiaRuim({ vivo: T, cego: { a: T } }, T), /preço/); assert.match(Q.vigiaRuim({ vivo: T, retry: { a: 4 }, retryAt: { a: T } }, T), /venda/); assert.equal(Q.vigiaRuim({ vivo: T, cego: { a: T - 600000 }, retry: { a: 9 }, retryAt: { a: T - 600000 } }, T), null, 'volta sozinho');
  const P = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', S = '11111111111111111111111111111111', K = ['EU', P, S, 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'LADRAO', 'Estranho'], progs = new Set([P, S, K[3]]), envia = (n) => { const b = Buffer.alloc(12); b.writeUInt32LE(2, 0); b.writeBigUInt64LE(BigInt(n), 4); return b; };
  const tx = (...ix) => ({ message: { header: { numRequiredSignatures: 1 }, staticAccountKeys: K.map((k) => ({ toBase58: () => k })), compiledInstructions: ix.map(([p, d, a = [0, 4]]) => ({ programIdIndex: p, data: d, accountKeyIndexes: a })) } }), venda = [1, Buffer.from([1])];
  assert.equal(reservaRuim(tx(venda, [2, envia(400000)]), 'EU', progs), null); assert.match(reservaRuim(tx(venda, [2, envia(900000000)]), 'EU', progs), /para fora/); assert.match(reservaRuim(tx(venda, [5, Buffer.from([1])]), 'EU', progs), /desconhecido/); assert.match(reservaRuim(tx(venda, [3, Buffer.from([4])]), 'EU', progs), /moedas/); assert.match(reservaRuim(tx(venda, [3, Buffer.from([9]), [0, 4]]), 'EU', progs), /outra carteira/); assert.match(reservaRuim(tx([2, envia(1)]), 'EU', progs), /não vende/); assert.match(reservaRuim(tx(venda), 'OUTRO', progs), /quem paga/);
  console.log('Teste das contingências: ok');
}
{ // 30/12: farejadoras 🐕
  const G = await import('./farejadora.mjs'), M = await import('./meu-jeito.mjs'), MIN = 60000, H = 60 * MIN, T0 = Math.floor(1798600000000 / MIN) * MIN; let sd = 7; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
  const grafico = (n) => { const q = []; let p = 1e-5; for (let i = 0; i < n; i++) { const o = p, c = o * (1 + (rnd() - 0.487) * 0.16), h = Math.max(o, c) * (1 + rnd() * 0.02), l = Math.min(o, c) * (1 - rnd() * 0.02); q.push([T0 + i * 15000, o, h, l, c, 200 + rnd() * 2000]); p = c; } return q; };
  let com = 0; for (let k = 0; k < 60; k++) { const q = grafico(400), fim = q[399][0] + 15000, a = M.simularVol(q, M.J, fim, [{ id: 'durante' }]).durante || [], b = G.dela(G.entradas(q, fim), T0 - 2 * MIN, T0).map((x) => x[1]); assert.deepEqual(b, a.map((x) => Math.min(x, 300)), `mesma conta do teste do jeito dela (${k})`); if (a.length) com++; } assert.ok(com > 5, `poucos gráficos com entrada: ${com}`);
  const e = [[T0 + MIN, 10, T0 + 3 * MIN], [T0 + 3 * MIN, 5, T0 + 9 * MIN], [T0 + 10 * MIN, -20, T0 + 11 * MIN], [T0 + 20 * MIN, 30, T0 + 21 * MIN], [T0 + 3 * H, 90, T0 + 4 * H]];
  assert.deepEqual(G.dela(e, T0 + 5 * MIN, T0).map((x) => x[1]), [-20, 30], 'só depois da compra dela e até 2 h'); assert.deepEqual(G.dela(e, T0, T0).map((x) => x[1]), [10, -20, 30], 'não entra de novo antes de sair'); assert.deepEqual(G.dela(e, T0 + 5 * MIN, T0 - 7 * H), [], 'moeda velha não conta');
  const D = 24 * H; assert.deepEqual(G.escolher([['a', T0], ['b', T0 - MIN], ['c', T0 - D], ['d', T0 - 2 * D]], new Set(['d']), 2).map((x) => x[0]), ['a', 'c'], 'espalha pelos dias');
  const RR = (n, r, lx, d0 = 0) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${d0}-${i}`, [T0 + (d0 + i % 6) * D, i < n * lx ? 1 : 0, 1, [[T0 + (d0 + i % 6) * D + i * MIN, r(i)]]]])), rt = { dias: 6, porDia: 10 };
  assert.equal(G.julgar(G.resumir(RR(24, () => 12, 0.1), 3), rt).v, 'promissora'); assert.match(G.julgar(G.resumir(RR(24, () => 12, 0.6), 3), rt).motivos[0], /compra lixo: 6\d%/); assert.equal(G.julgar(G.resumir(RR(24, () => -3, 0.1), 3), rt).v, 'nao');
  assert.match(G.julgar(G.resumir(RR(24, (i) => (i === 3 ? 300 : -4), 0.1), 3), rt).motivos[0], /metade|melhor/); assert.match(G.julgar(G.resumir(RR(6, () => 90, 0), 3), rt).motivos.join(), /6 de 20/); assert.match(G.julgar(G.resumir(RR(24, () => 12, 0.1), 3), { dias: 6, porDia: 300 }).motivos[0], /compra de tudo/);
  assert.equal(G.julgar(G.resumir({ ...RR(24, () => 12, 0.1), ...RR(18, () => 9, 0.1, 7) }, 3, T0 + 6.5 * D), rt).v, 'confirmada'); assert.equal(G.julgar(G.resumir({ ...RR(40, () => 12, 0.1), ...RR(18, () => 1, 0.1, 7) }, 3, T0 + 6.5 * D), rt).v, 'promissora', 'piorou nas novas: não confirma');
  assert.ok(G.resumir(RR(3, () => 90, 0), 3).nota < G.resumir(RR(40, () => 25, 0), 3).nota, 'três sortes não passam na frente de 40 entradas boas');
  const W1 = 'A'.repeat(40), W2 = 'B'.repeat(40), W3 = 'C'.repeat(40), W4 = 'D'.repeat(40), jt = G.juntar({ selet: { [W1]: { x: [T0, 'ok'] }, [W2]: { x: [T0 + MIN, 'ok'] }, [W4]: { x: [T0, 'ok'] } }, seguidas: [{ endereco: W1, apelido: 'Um' }], fila: { [W3]: { compras: [['y', T0]] }, [W2]: { compras: [['x', T0 + 9 * MIN], ['z', T0]] } }, golpe: new Set([W4]) });
  assert.deepEqual(Object.values(jt).map((x) => [x.de, x.compras.length]), [['seguida', 1], ['antiga', 2], ['busca', 1]]); assert.equal(jt[W2].compras[0][1], T0 + MIN);
  let relogio = T0 + 5 * H, ped = []; const gx = grafico(400), E = {}, dp = { E, reais: [{ mint: 'x', at: T0 + 30 * MIN, r: 40, usd: 5 }, { mint: 'x', at: T0 - MIN, r: 99, usd: 5 }], agora: () => relogio, espera: async () => {}, buscar: async (m, to) => { ped.push(m); return m === 'z' ? [] : gx.filter((k) => k[0] <= to); } };
  const q1 = await G.passada({ carteiras: jt, ...dp }); assert.deepEqual([[...ped].sort(), q1.lidas, q1.faltam, q1.linhas.length], [['x', 'y', 'z'], 3, 0, 3]); assert.deepEqual(q1.linhas.find((l) => l.carteira === W1).real, { n: 1, usd: 2 }); assert.equal(E.W[W1].R.x[2], 1); assert.ok(E.W[W2].sem.z);
  ped = []; await G.passada({ carteiras: jt, ...dp }); assert.equal(ped.length, 0, 'não lê de novo'); 
  const B = await import('./busca.mjs'), ne = (k, porDia, n1 = 1) => Array.from({ length: k }, (_, i) => { const b = T0 - Math.floor(i / porDia) * D - (i % porDia) * 5 * MIN; return [...Array.from({ length: n1 }, (_, z) => ({ mint: `m${i}`, is_buy: true, timestamp: b - MIN - z * 1000, sol_amount: 1, token_amount: 1 })), { mint: `m${i}`, is_buy: false, timestamp: b, sol_amount: 1, token_amount: 1 }]; }).flat();
  assert.equal(B.pista(ne(60, 20), T0).compras.length, 60); assert.match(B.pista(ne(9, 9), T0).fora, /poucas/); assert.match(B.pista(ne(500, 250), T0).fora, /de tudo/); assert.match(B.pista(ne(60, 20, 12), T0).fora, /robô/); assert.match(B.pista(ne(60, 20), T0 + 4 * D).fora, /parada/);
  const { writeFile: wf, readFile: rf, mkdtemp: mkd } = await import('node:fs/promises'), path = await import('node:path'), ds = await mkd(path.join((await import('node:os')).tmpdir(), 'fareja-')), e1 = process.env.FARO_ESTADO, s1 = process.env.FARO_BUSCA; process.env.FARO_ESTADO = ds; process.env.FARO_BUSCA = path.join(ds, 'busca.json');
  await wf(path.join(ds, 'busca-carteiras.json'), JSON.stringify({ vistas: { giro: { at: T0 - D, v: 'nao', m: 'gira demais', r: 1 }, rapida: { at: T0 - D, v: 'nao', m: 'rápida demais', r: 1 }, perdeu: { at: T0 - D, v: 'nao', m: 'perdeu nos últimos 14 dias', r: 1 } }, moedas: {}, linhas: [] }));
  const lidos = [], dp2 = { dx: async () => ({ monthly_remaining: 0 }), st: async (r) => { const w = /wallet\/([^/]+)/.exec(r)[1]; lidos.push(w); return { trades: ne(60, 20).map((t, i) => ({ tx: `t${i}`, token: t.mint, type: t.is_buy ? 'buy' : 'sell', time: t.timestamp, amount: 1, volumeSol: 1, volumeUsd: 60 })), hasNextPage: false }; }, sementes: [], historico: [], fora: new Set(), venc: () => ({ moedas: {}, c: { rapida: { X: [1, 1], Y: [1, 1] } } }), guardarTop: () => {}, buscarPools: async () => null };
  const b1 = await B.passada(dp2, T0); assert.deepEqual(lidos, ['rapida', 'giro'], 'só as recusadas por ritmo, a que lucrou em mais moedas primeiro'); assert.deepEqual(b1.farejar, { faltam: 0, lidas: 2, pistas: 2 }); const fj = JSON.parse(await rf(path.join(ds, 'farejar.json'), 'utf8')); assert.equal(fj.giro.compras.length, 60); assert.equal(b1.medidas, 3, 'continuam recusadas para cópia');
  await B.passada(dp2, T0 + H); assert.equal(lidos.length, 2, 'não relê'); await B.passada({ ...dp2, melhores: () => ['giro'] }, T0 + 2.5 * D); assert.deepEqual(lidos.slice(2), ['giro'], 'a que vai bem é relida para confirmar'); await B.passada({ ...dp2, sementes: ['novata'] }, T0 + 3 * H); assert.ok(JSON.parse(await rf(path.join(ds, 'farejar.json'), 'utf8')).novata.compras.length, 'recusada agora já vira pista sem gastar outra consulta'); assert.equal(lidos.filter((x) => x === 'novata').length, 1);
  if (e1 === undefined) delete process.env.FARO_ESTADO; else process.env.FARO_ESTADO = e1; if (s1 === undefined) delete process.env.FARO_BUSCA; else process.env.FARO_BUSCA = s1;
  console.log('Teste das farejadoras: ok');
}
{ // 31/12: venda de proteção insiste na hora (durag)
  const { insistir } = await import('./trader.mjs'); const roda = async ({ st, preco = () => 100, umaSo = false, max = 4, venceu, falhaEnvio = 0 }) => { let t = 0, n = 0; const env = [], logs = [];
    const p = insistir({ umaSo, max, venceu, agora: () => t, espera: async (ms) => { t += ms; }, log: (m) => logs.push(m), cotar: async () => preco(t), enviar: async () => { if (++n === falhaEnvio) throw new Error('Jupiter fora'); t += 500; const sig = `s${n}`; env.push([sig, t]); return { sig, min: preco(t) * 0.7, quote: { outAmount: preco(t) } }; }, status: async (S) => S.map((x) => st(x, t)) });
    return { ...(await p.then((x) => ({ sig: x.sig, ordens: x.ordens }), (e) => ({ erro: e.message }))), t, env, logs }; }, ok = { err: null, confirmationStatus: 'confirmed' }, ruim = { err: { InstructionError: [3, { Custom: 6001 }] } };
  const a = await roda({ st: (s, t) => (t > 2000 ? ok : null) }); assert.deepEqual([a.sig, a.ordens], ['s1', 1], 'normal: uma ordem só');
  const b = await roda({ st: (s, t) => (s === 's1' ? (t > 1500 ? ruim : null) : t > 4000 ? ok : null) }); assert.deepEqual([b.sig, b.ordens], ['s2', 2]); assert.ok(b.env[1][1] - 500 - 1500 < 1500, `recusada: tenta de novo na mesma hora (${b.env[1][1]})`);
  const cai = (t) => (t < 1000 ? 100 : 50), c = await roda({ preco: cai, st: (s, t) => (s === 's1' ? (t > 11000 ? ruim : null) : t > 6000 ? ok : null) }); assert.deepEqual([c.sig, c.ordens], ['s2', 2]); assert.ok(c.t < 7500, `caiu com a ordem no caminho: não espera a recusa (${c.t})`);
  const d = await roda({ preco: cai, umaSo: true, st: (s, t) => (s === 's1' ? (t > 11000 ? ruim : null) : ok) }); assert.deepEqual([d.sig, d.ordens], ['s2', 2]); assert.ok(d.env[1][1] > 11000, 'venda da metade nunca tem duas ordens vivas');
  const e = await roda({ preco: cai, st: (s, t) => (s === 's1' && t > 2000 ? { err: null, confirmationStatus: t > 9000 ? 'confirmed' : 'processed' } : null) }); assert.deepEqual([e.sig, e.ordens], ['s1', 1], 'já entrou, falta confirmar: não manda outra');
  const f = await roda({ st: () => ruim }); assert.match(f.erro, /6001/); assert.equal(f.env.length, 4); const g = await roda({ preco: cai, st: (s, t) => (s === 's1' ? (t > 8000 ? ok : null) : ruim) }); assert.equal(g.sig, 's1', 'a 1ª entrou no fim: vale ela');
  const h = await roda({ preco: cai, falhaEnvio: 2, st: (s, t) => (s === 's1' && t > 9000 ? ok : null) }); assert.equal(h.sig, 's1', 'falha ao mandar a 2ª não derruba a 1ª'); const i = await roda({ venceu: async (x) => x.sig === 's1', st: (s) => (s === 's2' ? ok : null) }); assert.equal(i.sig, 's2', 'expirou: manda outra'); assert.match((await roda({ st: () => null })).erro, /sem confirmação/);
  console.log('Teste da venda que insiste: ok');
}
{ // 31/12: cada compra e venda da mesma moeda é uma operação (MAXI)
  const h = (await import('node:fs')).readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), opsDe = new Function(`${h.slice(h.indexOf('// OPS-INICIO'), h.indexOf('// OPS-FIM'))}; return opsDe;`)();
  const b = (at, tokens, sol) => ({ at, tokens, sol, solUsd: 60 }), H = [b(4, -555, 0.0642), b(3, 555, -0.0817), b(2, -800, 0.0925), b(1, 800, -0.0819)], L = opsDe(H); assert.deepEqual(L.map((x) => [+x.pct.toFixed(1), x.at, x.fim]), [[12.9, 1, 2], [-21.4, 3, 4]]); assert.ok(Math.abs(L[1].pnl + 1.05) < 0.01);
  assert.equal(opsDe([b(1, 100, -1), b(2, 100, -1), b(3, -100, 3), b(4, -100, 1)]).length, 1, 'comprou mais e vendeu em partes: uma operação só'); const A = opsDe([b(1, 100, -1), b(2, -100, 2), b(3, 50, -1)]); assert.deepEqual([A.length, A[1].fim, A[1].pct], [2, undefined, null], 'aberta não tem resultado'); assert.deepEqual(opsDe([b(1, -5, 1)]), []);
  console.log('Teste das operações separadas: ok');
}
{ // 31/12: pés-quentes não passam na frente na fila do perfil Kerah
  const j = (await import('node:fs')).readFileSync(new URL('./jeito.mjs', import.meta.url), 'utf8'), ord = /q\.sort\((\(a, b\) => .*?)\); E\.quentes/.exec(j)[1], f = new Function(`return ${ord}`)();
  assert.deepEqual([{ n: 'fogo', pes: 3, i: { buys5: 30, sells5: 25 } }, { n: 'forte', pes: 0, i: { buys5: 60, sells5: 20 } }].sort(f).map((x) => x.n), ['forte', 'fogo']); console.log('Teste da fila sem preferência: ok');
}
{ // 31/12: moeda do grupo BANTHROPIC não entra no perfil Kerah e não avisa
  const Q = await import('./jeito.mjs'), V = await import('./vigias.mjs'), fs = await import('node:fs'), g = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8')).vigias.grupos, b = g.find((x) => x.id === 'banthropic'), W = b.carteiras.map((x) => x.endereco); assert.deepEqual([b.avisar, b.bloqueia, W.length, g.filter((x) => x.bloqueia).length], [false, true, 26, 1]);
  const E = { pausa: 0 }, T = Math.floor(Date.now() / 60000) * 60000 + 20000; V.decidir(b, (E.grupos = {}, E), [{ w: W[0], nome: 'x', mint: 'UMA', sol: 1, usd: null, at: T }], T); const M = Q.moedasDoGrupo(g, E, { compras: [{ carteira: W[5], mint: 'VIVA' }, { carteira: 'outra', mint: 'LIMPA' }] }); assert.deepEqual([...M.keys()], ['UMA', 'VIVA'], 'basta uma carteira do grupo'); assert.equal(Q.moedasDoGrupo(g.map((x) => ({ ...x, bloqueia: false })), E, {}).size, 0); assert.equal(Q.moedasDoGrupo(undefined, null, null).size, 0);
  let topo = 1.7e-5; const min = Math.floor(T / 60000), d = { log() {}, vigia: async () => ({ vivo: T }), avisar: async () => {}, salvar() {}, agora: async () => ({ px: 1.7e-5, mcap: 17000, nC: 30, nV: 10, entrou: 900, saiu: 300 }), velas: async () => [[min * 60000, 1.6e-5, topo, 1.5e-5, 1.7e-5, 1e6]], comprar: async (m) => { comprou.push(m); return { sig: 's' }; }, doGrupo: async () => M }, comprou = [], arm = () => ({ min, ok: 1, topo1: 1.6e-5, nasc: 1e-5, med: 1, queda: 30, x: { m: 'x', vez: 0, i: { symbol: 'X' } } });
  const J = { on: true, estado: 'ok', provado: true, caixa: { solUsd: 60, saldo: 5 }, compras: [], dev: { UMA: { ok: true }, LIMPA: { ok: true } }, arm: { UMA: arm(), LIMPA: arm() } }; await Q.gatilho(J, d, Q.P, T); assert.deepEqual(comprou, ['LIMPA'], 'na hora da compra confere de novo'); assert.match(J.barradas[0].por, /BANTHROPIC/); console.log('Teste do grupo bloqueado: ok');
  // 01/01 (Kerah): vela que recuou não entra; pavio embaixo com fechamento verde não impede
  assert.deepEqual([Q.pavios([0, 10, 20, 10, 14]), Q.pavios([0, 15, 20, 10, 20]), Q.pavios([0, 5, 5, 5, 5])], [{ cima: 60, baixo: 0 }, { cima: 0, baixo: 50 }, { cima: 0, baixo: 0 }]);
  const novo = (a = {}) => ({ on: true, estado: 'ok', provado: true, caixa: { solUsd: 60, saldo: 5 }, compras: [], dev: { LIMPA: { ok: true } }, arm: { LIMPA: { ...arm(), pv: { cima: 5, baixo: 40 }, ...a } } }); comprou.length = 0;
  topo = 1.8e-5; const r1 = novo(); await Q.gatilho(r1, d, Q.P, T); assert.equal(comprou.length, 0); assert.match(r1.barradas[0].por, /recuou 6% do pico/); topo = 1.72e-5; await Q.gatilho(r1, d, Q.P, T + 3000); assert.equal(comprou.length, 1, 'voltou para perto do pico: pode'); assert.deepEqual([r1.compras[0].recuo, r1.compras[0].pavio], [1.2, [5, 40]]);
  { // 01/01 10:56 (Kerah, SSP): 24 carteiras ligadas com 3,8% é Atenção, não rede; com 5%+ continua rede. Não tira pontos duas vezes
    const { notaRaioX: nr } = await import('./analyze.mjs'), cR = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8')).raiox.rede, fat = [3.76, 3.48, 3.19, 3.19, 2.33, 2.04, 2, 1.87, 1.52, 1.36, 1.32, 1.23, 1.12, 1.05, 1.02, 0.97, 0.95, 0.93, 0.78], x = (redes, insidersPct) => nr({ donos: fat.map((p, i) => ({ owner: 'd' + i, pct: p, ui: p * 1e7, ativa: i < 5, idadeH: 900 })), comum: [], redes, insidersPct, vendidoPct: 23.76, liqUsd: 13000, soltaUsd: 0 }, { liquidityUsd: 13000, mcapUsd: 42000 }, cR);
    const s1 = x([{ n: 24, pct: 3.78 }], 3.78), s2 = x([{ n: 24, pct: 5.2 }], 5.2); assert.deepEqual([s1.nota, s1.rede, s1.bundle, s1.ligadas], [40, null, false, { n: 24, pct: 3.78 }]); assert.match(s2.rede, /24 carteiras ligadas/); assert.equal(s2.nota, 10); assert.equal(s2.motivos.filter((m) => /ligadas|insiders/i.test(m.txt)).length, 1); assert.equal(x([{ n: 6, pct: 11 }], 11).nota, 10); assert.equal(x([], 0).nota, 50); console.log('Teste das carteiras ligadas com fatia pequena: ok'); }
  { // 01/01 10:56 (Kerah): cada assunto aparece uma vez só no cartão de Segurança
    const h = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), i = h.indexOf('  const SEG_ASSUNTO ='), S = new Function(`const crashAlert = () => null, hhmm = () => '09:39';${h.slice(i, h.indexOf('  const SEG_NOME =', i))}return segResumo`)(), al = (id, level, msg) => ({ id, level, msg, at: 1 }), d = Array.from({ length: 10 }, () => ({ pct: 2.47 }));
    const t = { rug: { insiders: 24 }, raiox: { at: 1, donos: d, top: 24.7, bots: 16, insidersPct: 3.78, redes: [{ n: 4, pct: 2.84 }], vendidoPct: 23.76, motivos: [{ pts: -30, txt: 'os maiores donos já venderam 23,8% da moeda desde o raio-x' }, { pts: -5, txt: '10 maiores donos com 24,7%' }, { pts: -15, txt: '16,0% com carteiras-robô (1.000+ transações), que costumam vender cedo' }, { pts: -10, txt: 'insiders com 3,8%' }, { pts: 0, bom: true, txt: 'sem origem de SOL em comum entre os maiores donos' }] }, safety: { alerts: [al('insiders', 'warn', 'Apareceram 24 carteiras ligadas entre si (insiders)'), al('insiders-soma', 'info', 'Insiders com 3,8% da moeda'), al('insiders-guardado', 'warn', 'Risco guardado: 2 insiders parados com 2,8% sem vender'), al('auto-venda', 'danger', 'Robô vendeu 100%')] } }, r = S(t);
    assert.deepEqual([r.olho.map((x) => x.k), r.bem.map((x) => x.k), r.fez.length], [['vendas', 'robos', 'ligadas'], ['top', 'origem'], 1]); assert.match(r.olho[2].txt, /^24 carteiras parecem ser das mesmas pessoas e juntas têm 3,8% da moeda\. É pouco/); assert.ok(![...r.olho, ...r.bem].some((x) => /insider/i.test(x.txt))); const g = S({ safety: { alerts: [al('liq-sumiu', 'danger', 'Liquidez caiu 62%')] } }); assert.deepEqual([g.olho[0].txt, g.olho[0].lv], ['Liquidez caiu 62%', 'danger']);
    const lv = new Function(`const crashAlert = () => null;${h.slice(h.indexOf('  const rxLevel = '), h.indexOf('  const safetyAttrs'))}return [levelOf, nivelCompra]`)(); assert.deepEqual([30, 31, 49, 50, 70].map((n) => lv.map((f) => f({ raiox: { nota: n } }))), [['danger', 'danger'], ['warn', 'danger'], ['warn', 'danger'], ['warn', 'warn'], ['ok', 'ok']]); console.log('Teste do cartão de Segurança sem repetição: ok'); }
  { // 01/01 11:02 (Kerah, goatbrain): o U no gráfico de 5 min. Compra cedo na 2ª verde e, na outra versão, na quebra do último topo
    const { simularU, formaU, juntar } = await import('./meu-jeito.mjs'), T = 1798800000000, q = []; let p = 2; const vela = (fecha, vol) => { const ab = p; for (let k = 0; k < 20; k++) { const o = ab + (fecha - ab) * k / 20, c = ab + (fecha - ab) * (k + 1) / 20; q.push([T + q.length * 15000, o * 1e-6, Math.max(o, c) * 1e-6, Math.min(o, c) * 1e-6, c * 1e-6, vol / 20]); } p = fecha; };
    for (const [f, v] of [[2.3, 900], [4, 3000], [6, 8000], [8.5, 15000], [7, 9000], [6.2, 4000], [5.6, 2000], [5.5, 1500], [6, 2500], [6.8, 3500], [7.9, 5000], [9.5, 8000], [15, 15000], [20, 15000], [14, 9000]]) vela(f, v); const r = simularU(q, undefined, T + q.length * 15000 + 1), u = formaU(juntar(q, 5).slice(0, 9));
    assert.ok(Math.abs(u.queda - 35.3) < 0.5 && u.topo > 8.4e-6); assert.ok(r.u60?.[0] > 80, `u60 ${JSON.stringify(r)}`); assert.ok(r.cedo?.[0] > 80 && r.quebra?.[0] > 40 && r.cedo[0] > r.quebra[0], JSON.stringify(r)); const rv = q.map((x, i) => [...x.slice(0, 5), i >= 160 && i < 220 ? x[5] * 0.02 : x[5]]); assert.ok(!simularU(rv, undefined, T + q.length * 15000 + 1).cedo, 'sem volume crescendo não compra cedo'); assert.equal(formaU([[0, 1, 2, 1, 2, 1, 1]]), null);
    { const w = []; let p1 = 2; const v1 = (f, v) => { const ab = p1; for (let k = 0; k < 4; k++) { const o = ab + (f - ab) * k / 4, c = ab + (f - ab) * (k + 1) / 4; w.push([T + w.length * 15000, o * 1e-6, Math.max(o, c) * 1e-6, Math.min(o, c) * 1e-6, c * 1e-6, v / 4]); } p1 = f; }; // goatbrain, 10:15 a 11:08
      for (const [f, v] of [[6, 900], [10.1, 900], [9.5, 185], [8.3, 598], [7.9, 562], [7.5, 235], [7.06, 739], [7.16, 236], [7.47, 57], [7.28, 48], [7.03, 91], [6.2, 898], [5.58, 343], [5.8, 156], [5.32, 154], [5.99, 612], [5.95, 42], [5.8, 43], [7.32, 1562], [7.05, 80], [7.13, 92], [7.9, 455], [9.15, 298], [10.4, 1254], [11, 578], [12.3, 481], [14.5, 516], [14, 300], [10, 300]]) v1(f, v);
      const g = simularU(w, undefined, T + w.length * 15000 + 1); assert.ok(g.u1?.[0] > 30, JSON.stringify(g)); assert.ok(g.u1m60?.[0] > 30, '60 a 75% do U, de 1 min'); assert.ok(!simularU(w.map((x) => [...x.slice(0, 5), 20]), undefined, T + w.length * 15000 + 1).u1, 'sem volume forte não entra'); } console.log('Teste do U no gráfico de 5 min: ok'); }
  { // 01/01 11:19 (Kerah): boas do dia. Números reais do Ranking de hoje: DIABLO entra; volume de robô, reprovada e sem plataforma ficam fora
    const { ehBoa, escolher: eb } = await import('./boas.mjs'), N = 1798813350233, ok = { m: 'DIA', c: 1798772810000, st: 'nova', mc: 139618, lq: 17699, h: 1233, v: [13213, 281299, 664953], b: [306, 4360], dv: 0, t10: 19.9, lp: 1, sus: 0, q: 25.9 }, e = (x) => ehBoa({ ...ok, ...x }, N);
    assert.deepEqual([e({}), e({ lp: 0 }), e({ st: 'reprovada' }), e({ v: [283561, 3128560] }), e({ dv: 35 }), e({ t10: 58 }), e({ q: 70 }), e({ c: N - 30 * 60000 }), e({ c: N - 25 * 3600000 }), e({ mc: 9000 }), e({ b: [3, 90] }), e({ c: null })], [true, ...Array(11).fill(false)]); assert.deepEqual(eb([{ ...ok, m: 'A', v: [1, 9000] }, ok, { m: 'X' }], N), ['DIA', 'A']);
    comprou.length = 0; const r = novo(); r.arm.LIMPA.x = { ...r.arm.LIMPA.x, de: 'boa' }; let usd = 0; const cp = d.comprar; d.comprar = async (m, sol) => { usd = sol * 60; return { sig: 's' }; }; await Q.gatilho(r, d, Q.P, T); assert.ok(Math.abs(usd - 1) < 0.01, 'a 1ª das boas é de US$ 1'); assert.equal(r.compras[0].de, 'boa'); const r2 = { ...novo(), provadoBoa: 1 }; r2.arm.LIMPA.x = { ...r2.arm.LIMPA.x, de: 'boa' }; await Q.gatilho(r2, d, Q.P, T); assert.ok(Math.abs(usd - 5) < 0.02); d.comprar = cp; console.log('Teste das boas do dia: ok'); }
  { // 01/01 11:19: o simulador das boas separa pela idade na hora da compra
    { const { simularFolga: f } = await import('./meu-jeito.mjs'), T = 1798800000000, q = []; let p = 10; for (const [b, vol] of [[30, 3000], [40, 3000], [34, 1500], [29, 1500], [31, 1500], [36, 3000], [38, 3000], [28, 1500], [27, 1000], [45, 4000], [70, 5000], [75, 5000], [50, 3000], [40, 1000], [40, 500]]) { const ab = p; for (let k = 0; k < 4; k++) { const o = ab + (b - ab) * k / 4, c = ab + (b - ab) * (k + 1) / 4; q.push([T + q.length * 15000, o * 1e-6, Math.max(o, c) * 1e-6, Math.min(o, c) * 1e-6, c * 1e-6, vol / 4]); } p = b; }
      const r = f(q, undefined, q.at(-1)[0]); assert.ok(r.hoje[0] < -15 && r.g20[0] > 50 && r.ng35[0] > 50, JSON.stringify(r)); const { simularFundo: fu } = await import('./meu-jeito.mjs'), z = fu(q, undefined, q.at(-1)[0]); assert.ok(z.q15 && z.info[0] === 27 && z.q25 && !z.q50, JSON.stringify(z)); }
    { const { simularQueda: sq } = await import('./meu-jeito.mjs'), T = 1798800000000, mk = (ps) => ps.map(([o, h, l, c, v = 900], i) => [T + i * 60000, o * 1e-6, h * 1e-6, l * 1e-6, c * 1e-6, v]), sobe = [[10, 12, 10, 12], [12, 20, 12, 20], [20, 20, 7, 8]];
      const a = sq(mk([...sobe, [8, 9, 8, 9], [9, 44, 9, 44], [44, 44, 40, 41]])); assert.deepEqual([a.q40, a.q62, a.r60, a.q70, a.topo], [[120], [120], [120], undefined, [44, 65]], 'caiu 65% e dobrou o topo');
      const b = sq(mk([...sobe, [8, 9, 5, 5], [5, 60, 5, 5, 3], [5, 6, 5, 5]])); assert.ok(b.q70[0] < 0 && b.q40[0] < 0, 'negócio de US$ 3 não conta como volta');
      const pre = [[10, 10, 10, 10, 2000], [10, 40, 10, 40, 2000], [40, 40, 33, 33, 500], [33, 33, 28, 28, 500], [28, 32, 28, 32, 900], [32, 38, 32, 37, 1500]], k = sq(mk([...pre, [37, 37, 24, 25], [25, 80, 25, 80], [80, 81, 79, 80]])); assert.ok(k.s15 && k.s15[0] < -15 && k.s25[0] < -25 && k.s40[0] > 90 && k.sem[0] > 90, JSON.stringify(k)); }
    const { simularBoas: sb } = await import('./meu-jeito.mjs'), T0 = 1798800000000, mk = (min) => { const L = [], add = (o, h, l, c, v) => L.push([T0 + L.length * 60000, o * 1e-6, h * 1e-6, l * 1e-6, c * 1e-6, v]); add(10, 30, 10, 30, 2000); while (L.length < min - 12) add(30, 31, 29.5, 30, 300); for (let p = 40; p > 29; p--) add(p, p, p - 1, p - 1, 400); add(29, 31, 29, 31, 900); add(31, 36, 31, 36, 1500); for (const p of [40, 46, 52, 60, 58, 40]) add(36, p + 1, 36, p, 1500); return L; };
    const k = (m) => { const L = mk(m), r = sb(L, undefined, L.at(-1)[0] + 60000); return Object.keys(r); }; assert.deepEqual(k(50), ['nova']); assert.deepEqual(k(120), ['h1a3', 'volta']); assert.deepEqual(k(300), ['h3a6', 'volta']); assert.deepEqual(k(500), ['h6a24', 'volta']); assert.ok(sb(mk(120), undefined, mk(120).at(-1)[0] + 60000).h1a3[0] > 0); assert.deepEqual(sb(mk(120).map((x) => [x[0], ...x.slice(1, 5).map((y) => y / 10), x[5]])), {}, 'abaixo de US$ 20 mil não conta'); console.log('Teste do simulador das boas: ok'); }
  { // caso COMPUTER: o preço dispara entre a decisão e a cotação. O limite de 25% acima da 1ª verde vale para o que vai ser pago
    const { acimaDoTeto: at } = await import('./trader.mjs'), teto = { sol: 2.016e-5 * 1.25 / 61, dec: 6 }, lam = 0.082e9; assert.match(at(176194.94e6, lam, teto), /^o preço disparou na hora da compra: 1\d% acima/); assert.equal(at(lam / 1e9 / (2.258e-5 / 61) * 1e6, lam, teto), null); assert.equal(at(1, lam, null), null); assert.equal(at('0', lam, teto), null);
    comprou.length = 0; let veio = null; const cp = d.comprar; d.comprar = async (m, sol, t) => { veio = t; throw Object.assign(new Error('o preço disparou na hora da compra: 13% acima do limite'), { caro: true }); }; const r = novo(); assert.equal(await Q.gatilho(r, d, Q.P, T), 0); assert.ok(Math.abs(veio.sol - 1.6e-5 * 1.25 / 60) < 1e-12); assert.deepEqual([r.compras.length, (r.falhas || []).length], [0, 0]); assert.match(r.barradas[0].por, /^o preço disparou/); assert.ok(r.arm.LIMPA.feito); d.comprar = cp; }
  { // caso Pip: migrou há 6 min, mas nasceu há 22 h
    comprou.length = 0; const ag = d.agora; d.agora = async () => ({ ...(await ag()), nasc: T - 22 * 3600000 }); const r = novo(); await Q.gatilho(r, d, Q.P, T); assert.equal(comprou.length, 0); assert.match(r.barradas[0].por, /^moeda velha: nasceu há 22 h/); assert.ok(r.fora.LIMPA); d.agora = async () => ({ ...(await ag()), nasc: T - 5 * 3600000 }); await Q.gatilho(novo(), d, Q.P, T); assert.equal(comprou.length, 1, '5 h pode'); d.agora = ag; comprou.length = 0; }
  { // painel: 1h, 6h e 24h de quem saiu da pump.fun há pouco vêm da Jupiter; 5 min e par antigo seguem no DexScreener
    const h = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), a = h.indexOf('  const PER_MS ='), b = h.indexOf('  // Mercado (10s)', a), f0 = globalThis.fetch; let pediu = 0, resp = [{ id: 'PIP', stats1h: { priceChange: 754, numBuys: 521, numSells: 458, buyVolume: 2, sellVolume: 1 }, stats24h: { priceChange: 786 } }];
    const X = new Function(`const LIVE = {};\n${h.slice(a, b > 0 ? b : h.indexOf('  async function pollLive', a))}\nreturn { variacaoDeVerdade, perDe, LIVE };`)(), pr = (min, dex = 'pumpswap') => ({ dexId: dex, pairCreatedAt: Date.now() - min * 60000, priceChange: { m5: -2.9, h1: -31.5, h6: -31.5, h24: -31.5 } }), so = { buys: 173, sells: 232, vol: 9 };
    globalThis.fetch = async () => { pediu++; if (!resp) throw new Error('fora'); return new Response(JSON.stringify(resp)); }; try { await X.variacaoDeVerdade({ PIP: pr(7), VELHA: pr(3000), CURVA: pr(7, 'pumpfun') }); await X.variacaoDeVerdade({ PIP: pr(7) }); assert.equal(pediu, 1, 'só a que migrou, e não repete em 25 s');
      assert.deepEqual(X.perDe('PIP', pr(7), 'h1', so), { chg: 754, buys: 521, sells: 458, vol: 3 }); assert.equal(X.perDe('PIP', pr(7), 'm5', so).chg, -2.9); assert.equal(X.perDe('PIP', pr(7), 'h24', so).chg, 786); assert.deepEqual(X.perDe('VELHA', pr(3000), 'h1', so), { chg: -31.5, ...so }); assert.equal(X.perDe('PIP', pr(90), 'h1', so).chg, -31.5, 'par com mais de 1 h já conta certo');
      resp = null; X.LIVE.varia = {}; await X.variacaoDeVerdade({ PIP: pr(7) }); assert.equal(X.perDe('PIP', pr(7), 'h1', so).chg, -31.5, 'sem a Jupiter, não quebra'); } finally { globalThis.fetch = f0; } console.log('Teste da idade e dos tempos: ok'); }
  { // 5 min no vermelho: só anota, compra do mesmo jeito
    comprou.length = 0; const ag = d.agora, r = novo(); d.agora = async () => ({ ...(await ag()), m5: -2.9 }); await Q.gatilho(r, d, Q.P, T); d.agora = ag; assert.deepEqual([comprou.length, r.compras[0].m5], [1, -2.9]); comprou.length = 0;
    assert.deepEqual(Q.conta5min([{ r: -20, m5: -3 }, { r: 30, m5: -1 }, { r: 5, m5: 0 }, { m5: -9 }, { r: 50 }]), { vermelho: { n: 2, lucro: 1, media: 5 }, verde: { n: 1, lucro: 1, media: 5 } }); }
  const r2 = novo({ max: 1.9e-5 }); await Q.gatilho(r2, d, Q.P, T); assert.match(r2.barradas[0].por, /recuou 11%/, 'pico visto ao vivo vale mesmo que o gráfico atrase'); console.log('Teste da vela que recuou: ok');
  { // 01/01 10:05 (Kerah): stop móvel do perfil dela a partir de +30%; entre +20% e +40% vende também se estiver fraca
    const TV = await import('./trail-vivo.mjs'), SG = await import('./signals.mjs'), V = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8')).venda, K = TV.smDaCompra(V, { mint: 'x' }), B = TV.smDaCompra(V, null);
    assert.deepEqual([K.ativarPct, K.distanciaPct, K.kerah, K.ligado, B.ativarPct, B.kerah, TV.smDaCompra(V, { despejo: 'x' }).ativarPct], [30, 25, true, true, 20, undefined, 20]);
    const anda = (ate, O) => { const v = {}; let r = null; for (let i = 0; i < 20; i++) r = TV.trailVivo(v, ate, 1, i * 3000, O) || r; return r && +r.stop.toFixed(3); }; assert.deepEqual([anda(1.29, K), anda(1.3, K), anda(1.5, K), anda(2, K), anda(1.3, B)], [null, 1.05, 1.125, 1.5, 1.144]);
    const vel = (L) => L.map((p, i) => [1e6 + i * 60000, p, p, p, p, 1]), pos = { entryPx: 1, entryAt: 1e6 }; assert.equal(SG.trailStop(vel([1, 1.2, 1.29, 1.2]), pos, K).ativo, false); const tr = SG.trailStop(vel([1, 1.5, 1.8, 1.6, 1.9, 2, 2, 2]), pos, K); assert.equal(+tr.stop.toFixed(3), 1.5, 'não cola no último fundo');
    const f = (g, n, a) => TV.estaFraca(g, n, a, K); assert.deepEqual([f(19, 5, 9), f(25, 1, 0), f(25, 2, 0), f(25, 1, 3), f(25, 0, 9), f(40, 2, 3)], [false, false, true, true, false, false]);
    assert.equal(TV.alertasDe({ safety: { alerts: [{ level: 'warn', id: 'a' }, { level: 'ok', id: 'b' }, { level: 'danger', id: 'vigia' }] }, raiox: { motivos: [{ txt: 'x', pts: 9 }, { txt: 'y', pts: 0, bom: true }, { txt: 'z', pts: 1 }] } }), 3);
    { const T0 = 1e9, b = { sai: true, at: T0, op: T0 - 60000, gain: 22, feita: false, agora: T0 + 90000 }, v = (o) => TV.saiaVale({ ...b, ...o }, K); assert.deepEqual([v({}), v({ sai: false }), v({ gain: 9 }), v({ feita: true }), v({ agora: T0 + 301000 }), v({ op: T0 + 1 }), TV.saiaVale(b, B)], [true, false, false, false, false, false, false], 'Saia da compra anterior ou velho não conta');
      const fx = (c, e, n = 10) => TV.saindoMais({ nC: n, nV: n, compraUsd: c, vendaUsd: e }); assert.deepEqual([fx(100, 125), fx(100, 124), fx(100, 300, 2), TV.saindoMais(null)], [true, false, false, false]);
      // roda a função de verdade da vigia: Saia com dinheiro saindo vende metade uma vez; entrando, não; 2 rodadas seguidas continua vendendo tudo
      const w = fs.readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'), i0 = w.indexOf('async function saiaInsistente('), cod = w.slice(i0, w.indexOf('\n}\n', i0) + 3), liga = (fl, mm = {}) => new Function('RODADA', 'mem', 'cfg', 'JEITO', 'smDaCompra', 'despejoCurto', 'saiaVale', 'saindoMais', 'estaFraca', 'alertasDe', 'fluxo1m', 'forcaAgora', 'log', 'saiaAgora', 'subindo', `${cod} return saiaInsistente;`)(1, mm, { venda: V }, { has: () => true }, TV.smDaCompra, () => null, TV.saiaVale, TV.saindoMais, TV.estaFraca, () => 0, async () => fl, async () => null, () => {}, TV.saiaAgora, TV.subindo);
      const moeda = () => ({ mint: 'M', symbol: 'M', _pair: 'p', position: { lastBuyAt: Date.now() - 600000 }, sinal: { tipo: 'saida', fase: 'sair', titulo: 'Bateu o stop móvel', at: Date.now() - 60000 } }), sai = { nC: 6, nV: 9, compraUsd: 70, vendaUsd: 127 };
      const r1 = await liga(sai)(moeda(), 1.19, 19, { pk: 1.5 }); assert.ok(r1?.saia && /saiu US\$ 127/.test(r1.txt), JSON.stringify(r1)); assert.equal(await liga(sai)(moeda(), 1.19, 19, { pk: 1.5, saiaMeia: true }), null); assert.equal(await liga({ ...sai, compraUsd: 900 })(moeda(), 1.19, 19, { pk: 1.5 }), null); assert.equal(await liga(sai)({ ...moeda(), sinal: { tipo: 'segura', fase: 'x', at: Date.now() } }, 1.19, 19, { pk: 1.5 }), null);
      // MITOSIS: topo de +52% mantido, agora +23%, a rodada ainda sem Saia: a vigia acha sozinha; topo de outra compra não vale; +40% ainda não devolveu metade
      const sem = () => ({ ...moeda(), sinal: undefined, _pair: null }), tv = (op, topo) => ({ trailVivo: { M: { op, topo } } }), r2 = await liga(sai, tv(7, 1.52))(sem(), 1.23, 23, { pk: 1.59, desde: 7 }); assert.ok(r2?.saia && /devolvendo o lucro: chegou a \+52%/.test(r2.txt), JSON.stringify(r2));
      assert.equal(await liga(sai, tv(6, 1.52))(sem(), 1.23, 23, { pk: 1.59, desde: 7 }), null); assert.equal(await liga(sai, tv(7, 1.52))(sem(), 1.4, 40, { pk: 1.59, desde: 7 }), null); assert.equal(TV.saiaAgora(1.29, 1, 12), null, 'topo abaixo de +30% não conta');
      // LOVEYDOVEY: US$ 42 x 65 no resumo atrasado, mas o preço subiu 15% em 10 s: não vende. Com o preço parado ou caindo, vende como antes
      const ag = Date.now(), jan = (a, b) => ({ trailVivo: { M: { op: 1, topo: 1.3, jan: [[ag - 20000, a], [ag - 5000, b]] } } }), al3 = { nC: 9, nV: 8, compraUsd: 42, vendaUsd: 65 }, m3 = () => ({ ...moeda(), sinal: undefined });
      const s1 = { pk: 1.31, exaN: 1 }; assert.equal(await liga(al3, jan(1.14, 1.2))(m3(), 1.31, 31, s1), null); assert.equal(s1.exaN, 0); assert.ok((await liga(al3, jan(1.32, 1.31))(m3(), 1.31, 31, { pk: 1.32, exaN: 1 }))?.fraca);
      const tx = (type, usdVolume, s) => ({ type, usdVolume, timestamp: new Date(ag - s * 1000).toISOString() }); assert.deepEqual(TV.fluxoTxs([tx('buy', 400, 3), tx('buy', 80, 50), tx('sell', 60, 20), tx('sell', 900, 75), { type: 'x' }], ag), { entrou: 480, saiu: 60, nC: 2, nV: 1 }); assert.equal(TV.fluxoTxs([tx('buy', 9, 90)], ag), null); assert.equal(TV.fluxoTxs(undefined, ag), null); assert.equal(TV.subindo(undefined, 1, ag), false); }
    console.log('Teste do stop móvel em +30%: ok'); }
  { // 01/01 (Kerah, faucat): moeda recebida de graça vai para Mortas sem aviso; compra de verdade, nunca
    const G = await import('./migalha.mjs'), m = (x) => G.ehMigalha({ held: true, heldAmount: 100, priceUsd: 0.0001, ...x }), rec = [{ tokens: 100, sol: 0.0001, est: 1 }], cpr = [{ tokens: 100, sol: 0.082 }];
    assert.deepEqual([m({ history: rec }), m({ history: rec, priceUsd: 0 }), m({ history: rec, priceUsd: 0.009 }), m({ history: rec, priceUsd: 0.02 }), m({}), m({ priceUsd: 0 }), m({ priceUsd: 0.05 }), m({ history: cpr }), m({ history: [...rec, ...cpr], priceUsd: 0 }), m({ held: false, history: rec })], [true, true, true, false, true, false, false, false, false, false]);
    const v = {}, T0 = 1e9, n = [{ mint: 'A', amount: 100 }, { mint: 'B', amount: 100 }, { mint: 'C', amount: 1 }]; assert.deepEqual(G.separar(n, { A: 0.0001, B: 0.05 }, v, T0), { migalhas: ['A'], espera: ['C'] }); assert.deepEqual(G.separar(n.slice(2), {}, v, T0 + 21000), { migalhas: [], espera: [] }, 'sem preço por 20 s: trata como compra');
    const h = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), i = h.indexOf('  const migalha = (t)'), f = new Function('MORTAS_MAO', `const mortaMao = () => false, isDust = () => false, posStart = () => Date.now(), valorDe = (t) => t.v || 0;${h.slice(i, h.indexOf('  // Resultado de uma operação encerrada', i))}return { isDead, muda };`);
    const P = f({}), q = (x) => { const t = { held: true, mint: 'X', priceUsd: 1, ...x }; return [P.isDead(t), P.muda(t)]; }; assert.deepEqual([q({ v: 0.01 }), q({ v: 0, priceUsd: 0, history: rec }), q({ v: 1.2, history: rec }), q({ v: 0, priceUsd: 0 }), q({ v: 0.1, history: cpr }), q({ v: 4.9, history: cpr })], [[true, true], [true, true], [false, false], [false, false], [false, false], [false, false]]); assert.deepEqual([f({ X: false }).muda({ held: true, mint: 'X', v: 0.01 })], [false]); console.log('Teste da moeda recebida de graça: ok'); }
  { // 01/01 (Kerah, SSP): números reais. O histórico sem a última venda não pode virar preço de entrada da compra nova
    const { posicaoAberta: pa } = await import('./posicao.mjs'), T = Date.parse('2027-01-01T12:00:00Z'), o = (min, tokens, sol) => ({ at: T + min * 60000, tokens, sol });
    const velho = [o(19, 39620.11, -0.032954), o(22, 106080.35, -0.082347), o(32, -109275.34, 0.0692)], venda = o(52, -36425.12, 0.0168), nova = o(85, 156845.98, -0.082109), seg = 156845.98;
    assert.equal(pa(velho, seg).fecha, false, 'era aqui que dava -35%'); assert.equal(pa([...velho, venda], seg).fecha, false); assert.equal(pa([...velho, venda], seg).tok, 0);
    const c = pa([...velho, venda, nova], seg); assert.ok(c.fecha && Math.abs(c.sol / c.tok - 5.235e-7) < 1e-10); assert.equal(pa([], seg).fecha, false); assert.equal(pa([nova, o(86, -78000, 0.05)], 78845.98).fecha, true, 'vendeu metade'); assert.equal(pa([nova], seg * 1.5).fecha, false, 'comprou mais');
    const { chartShape: cs } = await import('./analyze.mjs'), v = (l) => l.map((x, i) => [i * 300000, x[0], Math.max(...x), Math.min(...x), x[1], 100]), ssp = cs(v([[2, 6], [6, 20], [20, 40], [40, 73], [73, 60], [60, 45], [45, 40], [40, 38], [38, 35], [35, 33], [33, 32], [32, 31], [31, 32]]));
    assert.deepEqual([ssp.tipo, ssp.despencou, 32 > ssp.fibo], ['morta', false, true]); const rug = cs(v([[2, 6], [6, 20], [20, 40], [40, 73], [73, 8], [8, 7], [7, 7], [7, 6], [6, 6], [6, 6], [6, 6], [6, 6]])); assert.equal(rug.despencou, true);
    const h = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), i = h.indexOf('  function seloForma(t)'), S = new Function(`${h.slice(i, h.indexOf('\n', h.indexOf('  const SHAPE = {', i)))}return seloForma`)(), q = (shape, priceUsd, buys, vol) => S({ shape, priceUsd, periods: { m5: { buys, sells: 1, vol } } })?.[0];
    assert.deepEqual([q(ssp, 32, 90, 3000), q(ssp, 20, 90, 3000), q(ssp, 20, 3, 40), q(ssp, 32, 3, 40), q(rug, 6, 90, 3000), q({ tipo: 'organica' }, 1, 1, 1), q({ tipo: 'morta' }, 1, 1, 1)], ['Passou do topo', 'Passou do topo', 'Morta', 'Passou do topo', 'Morta', 'Orgânica', 'Passou do topo']); console.log('Teste da entrada que fecha com a carteira e do selo Morta: ok'); }
  // 01/01 (Kerah): cópia de moeda em movimento (caso real da SSP)
  const CP = await import('./copia.mjs'), N = Date.parse('2027-01-01T12:31:00Z'), mo = (id, name, symbol, h, vol, mcap, hc) => ({ id, name, symbol, firstPool: { createdAt: `2027-01-01T${h}Z` }, mcap, holderCount: hc, stats1h: { buyVolume: vol / 2, sellVolume: vol / 2 } });
  const og = mo('OG', 'Self-Splitter Protocol', 'SSP', '11:27:45', 232000, 41874, 9239), c1 = mo('C1', 'Self-Splitter Protocol', 'SSP', '12:02:54', 76000, 21378, 1118), c2 = mo('C2', 'self splitter protocol', '$SSP', '12:15:42', 412000, 16944, 163), dud = { ...mo('DUD', 'Solana Stability Protocol', 'SSP', '01:23:32', 0, 2800, 1), firstPool: { createdAt: '2026-10-23T01:23:32Z' } }, T0 = [og, c1, c2, dud];
  assert.equal(CP.ehCopia(og, T0, N), null, 'a original continua liberada'); assert.match(CP.ehCopia(c1, T0, N).por, /^cópia: já existe outra SSP mais antiga \(35 min antes\) negociando agora, com 9239 donos/); assert.equal(CP.ehCopia(c2, T0, N).mint, 'OG');
  assert.equal(CP.ehCopia(mo('X', 'Sunny Side Pup', 'SSP', '12:20:00', 9e4, 2e4, 200), [dud], N), null, 'outra parada não conta'); const grande = { ...mo('G', 'Zcash', 'ZEC', '01:00:00', 9e6, 9e9, 90000), firstPool: { createdAt: '2026-01-01T00:00:00Z' } }; assert.equal(CP.ehCopia(mo('Z', 'Zebra Cat', 'ZEC', '12:00:00', 9e4, 2e4, 200), [grande], N), null, 'só o símbolo igual ao de uma moeda antiga não é cópia'); assert.ok(CP.ehCopia(mo('Z', 'ZCASH', 'ZC', '12:00:00', 9e4, 2e4, 200), [grande], N));
  assert.match(CP.ehCopia(mo('V', 'Nova', 'NOVA', '10:00:00', 9e4, 2e4, 100), [mo('W', 'Nova', 'NOVA', '11:00:00', 9e4, 9e4, 900)], N).por, /bem mais popular/); const urls = []; assert.equal((await CP.procurar('C1', async (u) => { urls.push(u); return T0; })).mint, 'OG'); assert.equal(urls.length, 3); await assert.rejects(CP.procurar('NADA', async () => []), /não conhece/);
  { topo = 1.7e-5; comprou.length = 0; let resp = null, nC = 0; const dc = { ...d, copia: async () => { nC++; if (resp instanceof Error) throw resp; return resp; } }, r3 = novo(); r3.fora = {}; await Q.gatilho(r3, dc, Q.P, T); assert.equal(comprou.length, 0, 'espera conferir'); await Q.gatilho(r3, dc, Q.P, T + 3000); assert.deepEqual([comprou.length, nC], [1, 1], 'não é cópia: compra');
  { // 01/01 18:35 (Hemmy): nota dos donos lida antes de comprar
    topo = 1.7e-5; let nota = { nota: 20, ruim: 'nota do raio-x 20' }, nN = 0; const dn = { ...d, nota: async () => { nN++; if (nota instanceof Error) throw nota; return nota; } }, roda = async () => { comprou.length = 0; const r = novo(); r.fora = {}; await Q.gatilho(r, dn, Q.P, T); const antes = comprou.length; await new Promise((ok) => setTimeout(ok, 5)); await Q.gatilho(r, dn, Q.P, T + 3000); return [antes, comprou.length, r]; };
    { const [a, b, r] = await roda(); assert.deepEqual([a, b, nN], [0, 0, 1], 'nota 20 não compra'); assert.match(r.barradas.at(-1).por, /perigo nos donos: nota do raio-x 20/); } nota = { nota: 60, ruim: null }; { const [a, b] = await roda(); assert.deepEqual([a, b], [0, 1], 'nota boa compra'); } nota = new Error('fora'); { const [, b] = await roda(); assert.equal(b, 1, 'sem leitura segue como antes'); }
    assert.equal(Q.notaRuim({ nota: 31, top: 34 }), null); assert.equal(Q.notaRuim({ nota: 30, top: 35 }), 'nota do raio-x 30; 10 maiores donos com 35%'); console.log('Teste da nota antes da compra: ok'); }
    resp = { mint: 'OG', por: 'cópia: já existe outra' }; const r4 = novo(); r4.fora = {}; await Q.gatilho(r4, dc, Q.P, T); await Q.gatilho(r4, dc, Q.P, T + 3000); assert.equal(comprou.length, 1); assert.match(r4.fora.LIMPA.por, /^cópia/); assert.equal(r4.arm.LIMPA, undefined);
    resp = new Error('fora do ar'); const r5 = novo(); r5.fora = {}; await Q.gatilho(r5, dc, Q.P, T); await Q.gatilho(r5, dc, Q.P, T + 3000); assert.equal(comprou.length, 1, 'sem conferir, não compra'); assert.match(r5.barradas.at(-1).por, /não consegui conferir/); JSON.stringify(r5); } console.log('Teste da cópia: ok');
}
{ // 31/12: mutirão do resgate, todas as que faltam numa passada só
  const B = await import('./busca.mjs'), { mkdtemp, writeFile: wf, readFile: rf } = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const c = { ...B.B, porDia: 1200, reserva: 100, diaria: 125 }, T = Date.UTC(2027, 0, 1, 0, 10), H1 = 3600000;
  assert.equal(B.comMutirao(c, Date.UTC(2027, 0, 5)), c, 'acaba sozinho');
  const m = B.comMutirao(c, T); assert.deepEqual([m.farejaPassada, m.farejaDia, m.porDia, m.reserva, c.farejaPassada], [1400, 2000, 5500, 100, 40]); assert.ok(B.folga(10000, 0, T, m) >= 4100, 'a cota cheia cobre as que faltam e guarda a análise diária'); assert.ok(B.folga(300, 0, T + 6 * H1, m) === 0, 'sem saldo não gasta');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mut-')), ant = [process.env.FARO_ESTADO, process.env.FARO_BUSCA]; process.env.FARO_ESTADO = dir; process.env.FARO_BUSCA = path.join(dir, 's.json');
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZ', vistas = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`W${A[i % 33]}${A[Math.floor(i / 33)]}`.padEnd(40, 'x'), { at: T - 86400000, v: 'nao', m: 'rápida demais' }])); await wf(path.join(dir, 'busca-carteiras.json'), JSON.stringify({ vistas, moedas: {}, linhas: [], uso: {} }));
  let n = 0; const d = { dx: async (r) => { if (r === '/credits') return { monthly_remaining: 10000 }; n++; return { trades: [] }; }, venc: () => ({ c: {} }), sementes: [], historico: [], fora: new Set(), buscarPools: async () => [], medir: async () => null };
  const j = await B.passada(d, T, m); assert.deepEqual([n, j.farejar.faltam, Object.keys(JSON.parse(await rf(path.join(dir, 'farejar.json'), 'utf8'))).length], [120, 0, 120], 'lê todas na mesma passada');
  ['FARO_ESTADO', 'FARO_BUSCA'].forEach((k, i) => { if (ant[i] === undefined) delete process.env[k]; else process.env[k] = ant[i]; }); console.log('Teste do mutirão do resgate: ok');
}
{ // 31/12 (YUTO): par vazio do DexScreener não vira "liquidez sumiu", e o ban por engano é desfeito
  const A = await import('./analyze.mjs'), api = await import('./api.mjs'), BL = await import('./bloqueio.mjs'), { mkdtemp, writeFile: wf } = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path');
  const M = 'Acz33FxfQW3FVQepu2S9rtVQP8i7XDLU8VYUqDRzmHB6', b = { address: M, symbol: 'YUTO' }, q = { symbol: 'SOL' }, curva = { dexId: 'pumpfun', baseToken: b, quoteToken: q, priceUsd: '0.00002' }, bom = { dexId: 'pumpswap', baseToken: b, quoteToken: q, priceUsd: '0.0003', liquidity: { usd: 39000 } }, outro = { baseToken: { address: 'X' }, quoteToken: b, liquidity: { usd: 9e6 } };
  const t = { mint: M, entryLiquidityUsd: 25000 }, ruim = A.summarizeMarket([curva]); assert.equal(ruim.liquidityUsd, 0);
  const c = await A.conferirLiquidez(t, ruim, (m) => api.paresDaMoeda(m, async () => [outro, curva, bom])); assert.deepEqual([c.sumiu, c.corrigida, c.m.liquidityUsd, c.m.priceUsd], [false, true, 39000, 0.0003]); assert.equal(A.marketAlerts(t, c.m).some((x) => x.id === 'liq-sumiu'), false);
  assert.equal((await A.conferirLiquidez(t, ruim, async () => [{ ...bom, liquidity: { usd: 300 } }])).sumiu, true, 'golpe de verdade continua valendo');
  assert.deepEqual(await (async () => { const x = await A.conferirLiquidez(t, ruim, (m) => api.paresDaMoeda(m, async () => { throw new Error('fora'); })); return [x.sumiu, x.semLeitura]; })(), [false, true], 'sem leitura não bane');
  let n = 0; await A.conferirLiquidez(t, A.summarizeMarket([bom]), async () => { n++; return []; }); assert.equal(n, 0, 'liquidez normal não gasta consulta');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eng-')), ant = process.env.FARO_PUSH_DIR, antL = process.env.FARO_BLOQUEIO_ARQ; process.env.FARO_PUSH_DIR = dir; delete process.env.FARO_BLOQUEIO_ARQ; const D = '3FCk13xarXAdJEdsyfpLpgdHBZVriPCfysBEGPcQH5fA', E1 = '7'.repeat(43), E2 = '8'.repeat(43), T = Date.parse('2026-12-31T03:57:40Z');
  await wf(path.join(dir, 'devs-bloqueados-auto.json'), JSON.stringify({ creators: { [D]: { mint: M, at: T } }, envolvidos: { [E1]: { mint: M, at: T }, [E2]: { mint: 'outra', at: T } }, mints: { [M]: { at: T } } }));
  const L = await BL.lerBloqueio({ forcar: true }); assert.deepEqual([L.creators.has(D), L.mints.has(M), L.creators.has(E1), L.creators.has(E2)], [false, false, false, true]);
  if (ant === undefined) delete process.env.FARO_PUSH_DIR; else process.env.FARO_PUSH_DIR = ant; if (antL !== undefined) process.env.FARO_BLOQUEIO_ARQ = antL; await BL.lerBloqueio({ forcar: true }).catch(() => {}); console.log('Teste da liquidez conferida: ok');
}
{ // 31/12: carteira com 75%+ de lixo não traz moeda para o perfil Kerah
  const Q = await import('./jeito.mjs'), c = JSON.parse((await import('node:fs')).readFileSync(new URL('../config.json', import.meta.url), 'utf8')).perfilKerah.lixo, R = c.carteiras[0], far = { linhas: [{ carteira: R, lixo: { n: 58, pct: 79 } }, { carteira: 'J3EH', lixo: { n: 30, pct: 27 } }, { carteira: 'POUCA', lixo: { n: 5, pct: 80 } }, { carteira: 'NOVARUIM', lixo: { n: 20, pct: 75 } }, { carteira: 'SEM', lixo: null }] };
  const S = Q.carteirasLixo(far, c); assert.deepEqual([c.carteiras.length, S.has(R), S.has('J3EH'), S.has('POUCA'), S.has('NOVARUIM'), S.has('SEM')], [6, true, false, false, true, false]); assert.equal(Q.carteirasLixo({}, c).size, 6 + c.soTeste.length, 'sem medida vale a lista'); assert.equal(Q.carteirasLixo({ linhas: [{ carteira: c.manter[0], lixo: { n: 843, pct: 76 } }] }, c).has(c.manter[0]), false, 'a Bkaz não sai'); assert.equal(Q.carteirasLixo({ linhas: [{ carteira: R, lixo: { n: 40, pct: 30 } }] }, c).has(R), false, 'melhorou: volta');
  { const T = 'SOTESTE', q = { a: new Set([T]), b: new Set([T, 'OUTRA']) }, ct = { soTeste: [T] }; assert.ok(Q.carteirasLixo({ linhas: [{ carteira: T, lixo: { n: 30, pct: 5 } }] }, ct).has(T), 'só na simulação: nunca traz moeda, mesmo com pouco lixo');
    assert.deepEqual([Q.soDoTeste(q, 'a', ct), Q.soDoTeste(q, 'b', ct), Q.soDoTeste(q, 'c', ct), Q.soDoTeste(q, 'a')], [true, false, false, false]); }
  const T = Date.now(), k = (carteira, mint) => ({ carteira, mint, at: T - 60000, sol: 1, tokens: 1000 }), { M, quem } = Q.moedasDasSeguidas({ compras: [k(R, 'SOLIXO'), k(R, 'DUAS')], brutas: [k('J3EH', 'DUAS'), k('J3EH', 'BOA')] }, T, 60, S); assert.deepEqual([[...M.keys()].sort(), quem.DUAS.size, M.get('BOA').pxDela], [['BOA', 'DUAS'], 2, 0.06]);
  assert.ok((await import('node:fs')).readFileSync(new URL('./jeito.mjs', import.meta.url), 'utf8').includes("moedasDasSeguidas(ler(path.join(DIR(), 'ao-vivo.json')")); console.log('Teste das carteiras com lixo: ok');
}
{ // 31/12 (Hibidi): dev lido fica em disco, e a Jupiter cobre os donos quando RugCheck e blockchain recusam
  const A = await import('./api.mjs'), Q = await import('./jeito.mjs'), T = Date.now(), M = 'BZkUoEY92ZJ5fiQheNvXwzXZpfumAuKyDdMKuk9Rpump', D = 'CLQbfRGuigXKrBCUDk3gTkTJK4vFmLRpdW6tHrP6qTQw';
  const jup = async (u) => (/holders/.test(u) ? { holders: [{ address: 'CURVA', amount: 300, tags: [{ id: 'Bonding Curve' }] }, { address: D, amount: 13.5, holderTags: ['insider'] }, { address: 'X', amount: 30 }] } : [{ id: M, dev: D, totalSupply: 1000, holderCount: 104, audit: { devMints: 1 } }]);
  const j = await A.donosPelaJupiter(M, jup); assert.deepEqual([j.creator, j.topHolders[1].owner, j.topHolders[1].pct, j.knownAccounts.CURVA.type, j.totalHolders], [D, D, 1.35, 'AMM', 104]); await assert.rejects(A.donosPelaJupiter(M, async () => null));
  const l0 = console.log; console.log = () => {}; const cai = async () => { throw new Error('429'); }; const r = await A.relatorioDonos(M, { rug: cai, proprio: cai, jup: async () => j }); console.log = l0; assert.equal(r._jupiter, true); await assert.rejects(A.relatorioDonos(M, { rug: cai, proprio: cai }), 'a vigia não usa a Jupiter para a nota');
  assert.deepEqual([await Q.seguraPelaJupiter({ dev: D }, async () => j), await Q.seguraPelaJupiter({ dev: 'OUTRO' }, async () => j), await Q.seguraPelaJupiter({ dev: D }, cai)], [1.35, 0, null]);
  const L = new Map([['A', { at: T - 60000, d: { rede: { agoraPct: 1 } } }], ['RUIM', { at: T, d: {}, erro: true }], ['VELHA', { at: T - 31 * 60000, d: {} }]]), v = Q.lidosDoDisco(JSON.parse(JSON.stringify(Q.lidosParaDisco(L, T))), T); assert.deepEqual([...v.keys()], ['A']); assert.equal(Q.lidosDoDisco({}).size, 0);
  let cheia = 0; const d = await Q.lerDev(v, 'A', { olhar: async () => { cheia++; }, agora: async () => 2, donos: async () => null }, T); assert.deepEqual([cheia, d.rede.agoraPct], [0, 2], 'depois de reiniciar não lê tudo de novo'); console.log('Teste do dev guardado: ok');
}
{ // 31/12: até 100 seguidas, e as lentas divididas entre as voltas
  const { mkdtemp, writeFile: wf, readFile: rf } = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path'), { spawnSync } = await import('node:child_process'), dir = await mkdtemp(path.join(os.tmpdir(), 'seg-')), A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZ', e = (i) => `${A[i % 33]}${A[Math.floor(i / 33)]}`.padEnd(44, '1');
  await wf(path.join(dir, 'carteiras-seguidas.json'), JSON.stringify({ carteiras: Array.from({ length: 98 }, (_, i) => ({ endereco: e(i), apelido: `w${i}` })) })); const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const M = await import(${JSON.stringify(new URL('./manual.mjs', import.meta.url).href)}); const o = []; for (const w of ${JSON.stringify([98, 99, 100].map(e))}) o.push(await M.salvarSeguida(w, 'x').then((l) => l.length, (x) => x.message)); console.log(JSON.stringify(o));`], { env: { ...process.env, FARO_MAX_SEGUIDAS: '', FARO_PUSH_DIR: dir, FARO_ESTADO: dir }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop() || 'null'), [99, 100, 'Limite de 100 carteiras'], r.stderr);
  const { lentasDaVolta } = await import('./manual.mjs'), L = Array.from({ length: 95 }, (_, i) => ({ endereco: `w${i}` })), U = new Map(), vistas = new Map(); let t = 1e12, max = 0; for (let k = 0; k < 20; k++, t += 15000) { const v = lentasDaVolta(L, U, t, 60000); max = Math.max(max, v.length); for (const w of v) { if (U.has(w.endereco)) assert.ok(t - U.get(w.endereco) <= 75000, 'nenhuma fica para trás'); U.set(w.endereco, t); vistas.set(w.endereco, 1); } }
  assert.deepEqual([vistas.size, max], [95, 32]); console.log('Teste das 100 seguidas: ok');
}

{ // 31/12: nnnL só como fonte de moeda bem no início
  const F = await import('./fontes.mjs'), Q = await import('./jeito.mjs'), G = await import('./farejadora.mjs'), c = JSON.parse((await import('node:fs')).readFileSync(new URL('../config.json', import.meta.url), 'utf8')), [w] = F.lerFontes(c), T = Date.now(), MI = 60000;
  assert.deepEqual([w.apelido, w.ateMin, F.lerFontes(c, [w]).length], ['nnnL', 15, 0]);
  const op = (mint) => ({ mint, sol: -1, tokens: 1000 }), a = F.daFonte(w, op('NOVA'), T - 5 * MI, []), b = F.daFonte(w, op('VELHA'), T - 5 * MI, [a]), s = F.daFonte(w, op('SEMDADO'), T - 5 * MI, []), d = F.daFonte(w, op('DUAS'), T - 5 * MI, []); assert.equal(F.daFonte(w, op('NOVA'), T, [a]), null, 'só a 1ª compra');
  const f = await F.conferirIdade([a, b, s, d], T, async () => ({ NOVA: T - 6 * MI, VELHA: T - 120 * MI, DUAS: T - 6 * MI })); assert.deepEqual([f.length, a.nova, b.nova, s.nova, a.idadeSeg], [3, true, false, undefined, 60]);
  const av = { brutas: [a, b, s, d, { mint: 'DUAS', carteira: 'OUTRA', sol: 1, tokens: 1000, at: T - MI }] }, { M } = Q.moedasDasSeguidas(av, T, 60); assert.deepEqual([[...M.keys()].sort(), M.get('NOVA').de, M.get('NOVA').pxDela, M.get('DUAS').de, M.get('DUAS').fonte], [['DUAS', 'NOVA'], 'fonte', undefined, 'seguida', 'nnnL']);
  assert.ok(M.get('DUAS').pxDela > 0); assert.equal(Q.moedasDasSeguidas(av, T, 60, new Set([w.endereco])).M.has('NOVA'), false, 'com muito lixo para de trazer');
  const g = F.guardar({ [w.endereco]: { nome: 'nnnL', m: { ANTIGA: T - 15 * 24 * 60 * MI } } }, f, T); assert.deepEqual(Object.keys(g[w.endereco].m).sort(), ['DUAS', 'NOVA']); assert.equal(G.juntar({ golpe: new Set([w.endereco]), fontes: g })[w.endereco].compras.length, 2);
  // a marca de despejo dela não vale; a das outras vale
  const { mkdtemp, writeFile: wf, readFile: rf } = await import('node:fs/promises'), os = await import('node:os'), path = await import('node:path'), { spawnSync } = await import('node:child_process'), dir = await mkdtemp(path.join(os.tmpdir(), 'fon-')), O = 'B'.repeat(44), N = 'C'.repeat(44), x = { mint: 'D'.repeat(44), sym: 'U', at: 1, papel: 'despejo' }, y = { moedas: [{ mint: 'D'.repeat(44), sym: 'U' }], at: 1 };
  await wf(path.join(dir, 'lista-negra.json'), JSON.stringify({ carteiras: { [w.endereco]: y, [O]: y } })); await wf(path.join(dir, 'devs-bloqueados-auto.json'), JSON.stringify({ creators: {}, envolvidos: { [w.endereco]: x, [O]: x } }));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const M = await import(${JSON.stringify(new URL('./manual.mjs', import.meta.url).href)}), B = await import(${JSON.stringify(new URL('./bloqueio.mjs', import.meta.url).href)}); const g = await M.lerGolpistas(), L = await B.lerBloqueio({ forcar: true }), W = '${w.endereco}', O = '${O}', dono = (o) => !!B.motivoBloqueio({ mint: 'E'.repeat(44), holders: [{ owner: o, pct: 2 }], compra: true }, L); await M.registrarGolpistas([{ endereco: '${N}', papel: 'despejo', mint: 'F'.repeat(44), sym: 'X', pct: 2 }]); console.log(JSON.stringify([!!g[W], !!g[O], dono(W), dono(O)])); process.exit(0);`], { env: { ...process.env, FARO_PUSH_DIR: dir, FARO_ESTADO: dir }, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop() || 'null'), [false, true, false, true], r.stderr); assert.equal(Object.keys(JSON.parse(await rf(path.join(dir, 'lista-negra.json'), 'utf8')).carteiras).length, 3, 'o arquivo não perde a marca'); console.log('Teste da fonte nnnL: ok');
}

{ // 31/12: moedas em Análise para o perfil Kerah
  const A = await import('./analise-fonte.mjs'), T = Date.now(), H = 3600000, t = (mint, o = {}) => [mint, { mint, status: 'aguardando', firstSeen: T - H, ...o }];
  const L = A.escolher(Object.fromEntries([t('OK'), t('RADAR', { status: 'aprovada', firstSeen: T - 2 * H }), t('VELHA', { firstSeen: T - 7 * H }), t('BLOQ', { bloqueado: {} }), t('NAO', { reprovadaManual: 1 }), t('REP', { status: 'reprovada' }), t('MINHA', { held: true }), t('JUP', { soJupiter: true }), t('MICRO', { mcapUsd: 1500 })]), T);
  assert.deepEqual(L.map((x) => x.mint), ['OK', 'RADAR']); assert.equal(A.escolher(Object.fromEntries([t('JUP', { soJupiter: true })]), T, { jupiter: true }).length, 1);
  const antes = process.env.FARO_PUSH_DIR, { mkdtemp } = await import('node:fs/promises'); process.env.FARO_PUSH_DIR = await mkdtemp('/tmp/an-'); A.gravar(L, T); assert.equal(A.ler(T).length, 2); assert.equal(A.ler(T + H).length, 0, 'lista parada não vale'); { const { writeFile: wf } = await import('node:fs/promises'), alvo = A.ler(T)[0].mint; await wf(process.env.FARO_PUSH_DIR + '/devs-bloqueados-log.json', JSON.stringify({ moedas: [{ mint: alvo, funil: 'Recém-lançadas', motivo: 'Dev comprou grande no lançamento (5.00 SOL, 13.1% do supply)' }] })); assert.ok(!A.ler(T).some((x) => x.mint === alvo), 'VIGGO: barrada nas Recém-lançadas não volta pela Análise'); assert.equal(A.ler(T).length, 1); } if (antes == null) delete process.env.FARO_PUSH_DIR; else process.env.FARO_PUSH_DIR = antes; console.log('Teste da fonte Análise: ok');
}

{ // 31/12: aba Ranking (junta, consulta, monta)
  const K = await import('./ranking.mjs'), T = Date.now(), MIN = 60000, H = 60 * MIN;
  const P = K.doPainel({ a: { mint: 'a', symbol: 'A', firstSeen: T - H, status: 'aguardando', seguidaEv: [{ tipo: 'compra', carteira: 'w1' }, { tipo: 'venda', carteira: 'w9' }] }, b: { mint: 'b', firstSeen: T, status: 'nova', bloqueado: true }, c: { mint: 'c', firstSeen: T - 30 * H, status: 'nova' }, d: { mint: 'd', firstSeen: T, status: 'nova', reprovadaManual: 1 } }, T);
  assert.deepEqual(P.map((x) => x.mint), ['a'], 'bloqueada, reprovada por ela e com mais de 24 h ficam fora'); assert.deepEqual(P[0].w, ['w1']);
  const E = K.juntar({}, { painel: P, vivo: [{ mint: 'a', carteira: 'w2', at: T }, { mint: 'g', carteira: 'w1', at: T }], novas: [{ mint: 'npump', symbol: 'N', criada: T - 5 * MIN }, { mint: 'a', criada: T - H }] }, T, new Set(['g']));
  assert.deepEqual(Object.keys(E.m).sort(), ['a', 'npump'], 'barrada não entra'); assert.equal([...E.m.a.o].sort().join(''), 'acn'); assert.deepEqual(E.m.a.w, ['w1', 'w2']); assert.deepEqual(K.escolher(E, T).sort(), ['a', 'npump']);
  const s = (g, b, x, v) => ({ priceChange: g, numBuys: b, numSells: x, buyVolume: v, sellVolume: v / 2 }), j = (id, px, st) => ({ id, symbol: id.toUpperCase(), launchpad: id === 'npump' ? 'pump.fun' : undefined, usdPrice: px, mcap: px * 1e9, liquidity: 3000, firstPool: { createdAt: new Date(T - H).toISOString() }, stats5m: st, stats1h: st, stats6h: st, stats24h: st, audit: { devBalancePercentage: 9.44, topHoldersPercentage: 41 } });
  K.aplicar(E, ['a', 'npump'], [j('a', 1e-5, s(10, 30, 10, 900)), j('npump', 27.96 * 60 / 1e9 * 5, s(80, 60, 20, 5000))], T, 60);
  let o = K.montar(E, T); assert.equal(o.vivas, 2); const n = o.moedas.find((x) => x.m === 'npump'); assert.ok(Math.abs(n.g[4] - 400) < 1, 'desde o nascimento'); assert.equal(n.v[0], 7500); assert.equal(n.lp, 1); assert.equal(o.moedas.find((x) => x.m === 'a').lp, 0, 'mercado criado pelo próprio dev'); assert.equal(o.moedas.find((x) => x.m === 'a').g[4], null); assert.equal(n.dv, 9.4); assert.deepEqual(n.e, [5000, 2500]); assert.equal(o.moedas.find((x) => x.m === 'a').w, 2);
  assert.deepEqual(K.escolher(E, T + 30000), [], 'não repete a consulta antes da hora'); assert.equal(K.escolher(E, T + MIN).length, 2);
  K.aplicar(E, ['a'], [j('a', 1e-6, s(-90, 0, 0, 0))], T + MIN, 60); assert.equal(K.montar(E, T + MIN).vivas, 1, 'parada sai da lista'); assert.ok(!K.escolher(E, T + 10 * MIN).includes('a')); assert.ok(K.escolher(E, T + 32 * MIN).includes('a'), 'e é conferida a cada 30 min');
  let salvo = null, n2 = 0; const d = { fontes: () => ({}), fora: () => new Set(), buscar: async () => { n2++; throw new Error('Jupiter 429'); }, solUsd: () => 60, log: () => {}, espera: async () => {}, salvar: (_, x) => { salvo = x; } };
  await K.volta(E, d, T + 40 * MIN); await K.volta(E, d, T + 41 * MIN); assert.equal(n2, 1, 'recusou: para 2 min'); assert.ok(salvo.at); K.juntar(E, {}, T + 25 * H); assert.equal(Object.keys(E.m).length, 0, 'sai depois de 24 h');
  { const h = (await import('node:fs')).readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), i = h.indexOf('  const somaNota ='), X = new Function(`${h.slice(i, h.indexOf('  function applyLiveAlerts(', i))} return { somaNota, notaCerta };`)(), P = [{ pts: 15 }, { pts: 49 }], n = (score, level, scoreParts = P) => { const t = { score, safety: { level }, scoreParts }; X.notaCerta(t); return t.score; };
    assert.deepEqual([n(0, 'warn'), n(0, 'danger'), n(30, 'ok'), n(0, 'ok', [])], [64, 0, 30, 0], 'nota zerada só enquanto está em Perigo'); }
{ const { redeSoAtencao: z, mergeSafety: ms } = await import('./analyze.mjs'), R = { soAlerta: true }, h = (nota) => z({ held: true, raiox: { nota } }, R); assert.deepEqual([h(40), h(31), h(30), h(0), h(undefined), z({ raiox: { nota: 10 } }, R), z({ held: true, raiox: { nota: 40 } }, {})], [true, true, false, false, false, true, false], 'rede com nota acima de 30: só Atenção');
    assert.equal(ms(null, [{ id: 'rede', level: 'warn', msg: 'x' }, { id: 'liq-caiu', level: 'danger', msg: 'y' }], 1).level, 'danger', 'liquidez continua Perigo'); }
    { const { resumoPublico: rp } = await import('./perfil-publico.mjs'), N = Date.parse('2027-01-01T17:00:00Z'), h = 3600000, c = (o) => ({ ok: true, mint: 'm', symbol: 'X', usd: 5, vez: 1, de: 'seguida', quem: ['SEGREDO'], sig: 'ASSINATURA', at: N - 2 * h, fim: N - h, r: 10, por: 'stop', ...o });
    const R = rp({ on: true, total: 64.42, compras: [c(), c({ r: -20, fim: N - h / 2 }), c({ r: -10, fim: N - h / 4 }), c({ r: undefined, por: 'vendida por você' }), c({ r: undefined, fim: undefined, at: N - 60000 }), c({ ok: false }), c({ at: N - 100 * h, fim: N - 99 * h, r: 50 })] }, { at: N - 5000, total: 64.42 }, N);
    assert.deepEqual([R.desdeOComeco, R.perdasSeguidasAgora, R.abertas.length, R.operacoes.length, R.porDia['2027-01-01'].resultadoUsd, R.gerado], [{ fechadas: 4, noLucro: 2, resultadoUsd: 1.5 }, 2, 1, 4, -1, '2027-01-01T14:00:00-03:00']); assert.ok(!/64\.42|SEGREDO|ASSINATURA/.test(JSON.stringify(R)), 'sem saldo, carteiras ou assinatura'); }
  { const { soEcho: se, daEcho: de } = await import('./analyze.mjs'), { alertasDe: al } = await import('./trail-vivo.mjs'), { sinal: sn } = await import('./meu-jeito.mjs'), m = (g) => `1 carteira de despejo de golpes anteriores (${g}) com 1,1% desta moeda`;
    assert.deepEqual([se(m('ECHO')), se(m('ECHO, X; ECHO')), se(m('ECHO; MiaoMiao')), se(m('MiaoMiao')), se('Dev já fez golpe antes (ECHO): está na lista negra'), se(null), de({ id: 'primeira-fatia', quem: ['echo'] }), de({ id: 'primeira-fatia', quem: ['SHEEP'] })], [true, true, false, false, false, false, true, false], 'só a ECHO fica de fora do Perigo');
    assert.equal(al({ safety: { alerts: [{ id: 'lista-negra', level: 'danger', msg: m('ECHO') }, { id: 'x', level: 'warn' }] } }), 1); const c = [[1.77, 11.2, 1.77, 5.89], [5.89, 10.1, 4.93, 10], [10, 10.9, 7.7, 7.9], [7.9, 7.9, 5.4, 5.7], [5.7, 7.6, 4.71, 7.48]].map((x, i) => [i * 60000, ...x.map((y) => y * 1e-6), 2000, (i + 1) * 60000]), q = sn(c, { verdes: 1, quedaMin: 15, quedaMax: 60, mcapMin: 0, vol5: 0, volLivre: true });
    assert.equal(Math.round(q.queda), 58, 'queda de verdade, sem o preço de nascimento'); }
  console.log('Teste do ranking: ok');
}

{ // 31/12: aviso de queda também no Segurar (a m/m caiu 88% esquecida)
  const S = await import('./manual.mjs'), M = {}, marca = (n) => { M.a.n = n; };
  assert.equal(S.quedaNova(M, 'a', 1, null), 0); assert.equal(S.quedaNova(M, 'a', 1, -14), 0); assert.equal(S.quedaNova(M, 'a', 1, -16), 15); marca(15);
  assert.equal(S.quedaNova(M, 'a', 1, -20), 0, 'uma vez cada'); assert.equal(S.quedaNova(M, 'a', 1, -52), 50, 'queda de uma vez avisa o degrau maior'); marca(50); assert.equal(S.quedaNova(M, 'a', 1, -80), 0);
  assert.equal(S.quedaNova(M, 'a', 2, -31), 30, 'compra nova começa de novo');
  assert.match(S.textoQueda('m/m', -16.2, 100).texto, /em Segurar: o robô segura até cair 30% da sua entrada/);
  { // 01/01 11:42 (Kerah): em Segurar, caiu o limite da entrada vende tudo
    const M = {}, v = (op, g, o) => S.limiteSegurar(M, 'a', op, g, o); assert.deepEqual([v(1, -10), v(1, null), v(1, -29.9), v(1, -30), v(1, -55)], [false, false, false, true, true]); assert.deepEqual([v(2, -60), v(2, -35), v(2, -25), v(2, -31)], [false, false, false, true], 'já estava abaixo quando ela escolheu: só se voltar e cair de novo'); assert.equal(v(3, -60, { compraHaMs: 30000 }), true, 'caiu logo depois da compra: vende');
    const w = (await import('node:fs')).readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'), iL = w.indexOf('if (await stopSegurar(t, px, gS, SEGt'); assert.ok(iL > w.indexOf('if (SEGt.alvoPct === MANUAL)') && iL > w.indexOf('const recP = recuperarPct'), 'Só manual e Recuperar ficam de fora'); assert.match(w, /const PROTECT = new Set\(\[[^\]]*'stop-segurar'/); 
    { // HIVE: no laço rápido, vende na 1ª leitura da Jupiter abaixo de -30%; Só manual e Recuperar nunca; preço errado de um instante não vende
      const a = w.indexOf('const noSegurar ='), cod = w.slice(a, w.indexOf('async function radarRapido', a)), T = { mint: 'H', position: { lastBuyAt: Date.now() - 7 * 60000 } }, roda = async (alvo, L, cot) => { const v = [], F = new Function('segurarDe', 'MANUAL', 'recuperarPct', 'limiteSegurar', 'STOP_SEGURAR', 'cfg', 'mem', 'cotarJup', 'conferirJup', 'sell', `let ESC_PAINEL = {};${cod} return { noSegurar, stopSegurar };`)(() => ({ alvoPct: alvo, desdeAt: 5 }), S.MANUAL, S.recuperarPct, S.limiteSegurar, S.STOP_SEGURAR, {}, {}, async () => cot, async () => null, async (t, why) => v.push(why)); for (const px of L) { const s = F.noSegurar(T); if (s && await F.stopSegurar(T, px, (px / 1.545e-5 - 1) * 100, s, 'Jupiter')) break; } return v; };
      assert.deepEqual(await roda(100, [1.1e-5, 9.1e-6, 7.4e-6], 9e-6), ['caiu 42% da sua entrada (limite de -30% do modo Segurar)']); assert.equal((await roda(999, [9e-6], 0)).length, 1, 'Infinito, sem cotação'); assert.deepEqual([(await roda(S.MANUAL, [5e-6], 5e-6)).length, (await roda(S.MANUAL + 75, [5e-6], 5e-6)).length, (await roda(100, [9e-6], 1.4e-5)).length, (await roda(100, [1.15e-5], 1.15e-5)).length], [0, 0, 0, 0]); }
    console.log('Teste do limite de -30% no Segurar: ok'); }
   assert.match(S.textoQueda('X', -31, S.MANUAL).texto, /em Só manual: o robô não vai vender/); assert.equal(S.textoQueda('m/m', -16.2, 100).titulo, '✋ m/m caiu 16%');
  const w = (await import('node:fs')).readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'), iG = w.indexOf('golpe no contrato (vende mesmo no Segurar)'), iA = w.indexOf('avisarQueda(t, px, gS, mem, SEGt.alvoPct)'); assert.ok(iG > 0 && iA > iG, 'golpe vende antes do aviso');
  console.log('Teste do aviso no Segurar: ok');
}
{ // 01/01 14:46 (Kerah, Paradigm): correção de preço não é liquidez saindo
  const { liquidezTirada: L } = await import('./trail-vivo.mjs'), h = (...a) => a.map((x, i) => [i, x[0], x[1], x[2] || 'P']);
  assert.ok(L(h([10000, 4e-5], [7071, 2e-5])) < 1, 'preço -50% tira 29% da liquidez em dólar sem ninguém mexer'); assert.ok(L(h([10000, 4e-5], [3162, 4e-6])) < 1, 'nem com -90%');
  assert.equal(Math.round(L(h([10000, 4e-5], [6000, 4e-5]))), 40, 'preço igual e liquidez menor: tiraram'); assert.ok(L(h([10000, 4e-5], [3000, 2e-5])) > 55, 'os dois juntos');
  assert.equal(L(h([10000, 4e-5, 'A'], [3000, 4e-5, 'B'])), 0, 'par diferente não se compara'); assert.equal(L([[1, 500]]), 0); assert.equal(L([]), 0);
  const fs = await import('node:fs'), w = fs.readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'), d = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
  assert.ok(/if \(liqReal >= liqPct && !segurando/.test(w) && !/liqDrop >= liqPct/.test(w));
  const P = new Function(d.slice(d.indexOf('const liqTirada = '), d.indexOf('\n', d.indexOf('const liqTirada = '))) + '; return liqTirada')(); for (const x of [h([10000, 4e-5], [7071, 2e-5]), h([10000, 4e-5], [6000, 4e-5])]) assert.ok(Math.abs(P(x) - L(x)) < 1e-9);
  console.log('Teste da liquidez tirada: ok');
}
{ // 01/01 15:19 (Kerah): reentrada rápida depois do stop, com a Paradigm de verdade (velas de 15 s, em milionésimos)
  const { simularRapida: f, acharVolta: a } = await import('./meu-jeito.mjs'), T = 1798824120000, P = [[5.8,10.52,5.8,8.75,3861],[8.75,11.2,7.41,8.29,5852],[8.29,8.29,6.21,6.92,2450],[6.92,6.92,5.47,5.89,2102],[5.89,6.32,4.93,5.01,1971],[5.01,7.48,5.01,6.79,1349],[6.79,9.11,6.74,8.74,1736],[8.74,10.11,8.42,10.04,1038],[10.04,10.88,9.52,10.23,1374],[10.23,10.23,9.04,9.22,519],[9.22,9.22,8.11,8.11,671],[8.11,8.11,7.74,7.92,220],[7.92,7.92,6.36,6.37,839],[6.37,6.37,5.97,5.97,98],[5.97,5.97,5.45,5.87,398],[5.87,5.96,5.71,5.71,240],[5.71,5.71,5.25,5.25,121],[5.25,5.25,4.71,5.02,296],[5.02,7.63,5.02,7.5,1059],[7.5,7.53,7.24,7.48,207],[7.48,9.44,7.46,9.06,653],[9.06,10.68,8.88,10.67,468],[10.67,10.68,10.07,10.07,340],[10.07,10.07,9.41,9.41,265],[9.41,9.68,9.19,9.21,345],[9.21,9.21,8.54,8.54,138],[8.54,8.73,7.83,8.73,396],[8.73,8.73,7.62,7.81,504],[7.81,8.75,7.77,8.54,420],[8.54,9.25,8.54,8.54,473],[8.54,11.19,7.93,11.11,1459],[11.11,12.52,11.11,11.77,862],[11.77,13.57,11.77,12.34,1034],[12.34,13.47,12.34,12.67,776],[12.67,13.57,12.39,12.39,603],[12.39,12.39,9.93,10.73,1366],[10.73,11.39,10.21,11.39,560],[11.39,15.1,11.34,15.1,1117],[15.1,16.89,14.21,16.69,1148],[16.69,20.17,15.1,19.85,2228],[19.85,21.35,19.52,20.01,1528],[20.01,20.01,18.35,18.54,543],[18.54,18.54,16.71,16.77,705],[16.77,19.92,15.85,19.92,1384],[19.92,20.07,18.33,18.33,521],[18.33,19.01,18.2,19.01,626],[19.01,25.27,18.74,24.24,3257],[24.24,24.83,20.69,22.89,2652]].map((x, i) => [T + i * 15000, ...x.slice(0, 4).map((y) => y * 1e-6), x[4]]);
  const g = a(P, 9.4e-6, Date.parse('2027-01-01T17:29:15Z'), { min: 10, f: 1 }); assert.equal(new Date(g.at).toISOString().slice(11, 19), '17:29:45', 'volta a passar da entrada'); assert.ok(Math.abs(g.px - 1.111e-5) < 1e-9); assert.equal(a(P, 8e-6, Date.parse('2027-01-01T17:29:15Z'), { min: 10, f: 1 }), null, 'mais de 25% acima da entrada já passou da zona');
  assert.equal(a(P, 9.4e-6, Date.parse('2027-01-01T17:29:15Z'), { min: 10, f: 9 }), null, 'sem força não entra'); assert.equal(a(P.map((x) => [x[0], ...x.slice(1, 5).map((y) => y * 0.3), x[5]]), 2.82e-6, T + 300000, { min: 10, f: 1 }), null, 'abaixo de US$ 5 mil não');
  const r = f(P, { verdes: 2, tf: 1, quedaMin: 15, quedaMax: 60, mcapMin: 5000, vol5: 1500, vezes: 3, stop: 15, deslize: 3, custo: 3.5 }, P[P.length - 1][0] + 15000); console.log('Paradigm no teste:', JSON.stringify(r)); assert.deepEqual(f([]), {}); const P2 = P.map((x, i) => (i === 18 ? [x[0], x[1], 9e-6, ...x.slice(3)] : x)), r2 = f(P2, { verdes: 2, tf: 1, quedaMin: 15, quedaMax: 60, mcapMin: 5000, vol5: 1500, vezes: 3, stop: 15, deslize: 3, custo: 3.5 }, P[P.length - 1][0] + 15000); console.log('Paradigm, pagando o que o robô pagou:', JSON.stringify(r2)); assert.ok(r2.nentrada[0] > 0 && r2.hoje[0] < -15, 'a Paradigm teria voltado');
  const { simularSegura: sg } = await import('./meu-jeito.mjs'), z = (...c) => c.map((x, i) => [T + i * 15000, ...x.slice(0, 4).map((y) => y * 1e-6), 900]), base = { verdes: 2, tf: 1, quedaMin: 15, quedaMax: 60, mcapMin: 5000, vol5: 1500, vezes: 3, stop: 15, deslize: 3, custo: 3.5 }, ini = [[9, 10, 9, 10], [10, 10, 10, 10], [10, 10, 10, 10], [10, 11, 10, 11]], w = sg(z(...ini, [11, 11, 6, 7], [7, 25, 7, 24], [24, 24, 17, 17]), base, T + 105000); assert.ok(w.c15[0] < -15 && w.c30[0] < -30 && w.c50[0] > 60 && Math.abs(w.c100sem[0] - 96.5) < 0.2, JSON.stringify(w)); assert.ok(sg(z(...ini, [11, 11, 0.1, 0.1]), base, T + 75000).csem[0] < -98, 'rug sem limite perde tudo');
  console.log('Teste da reentrada rápida: ok');
}
{ // 01/01 15:22 (Kerah, LM): moedas recebidas de graça
  const { recebidas: r } = await import('./exporta-sim.mjs'); assert.deepEqual(r({ wallet: { ops: [{ mint: 'a', at: 5, tokens: 10, sol: -0.002 }, { mint: 'a', at: 9, tokens: 900, sol: -0.03 }, { mint: 'b', at: 7, tokens: 5, sol: -0.08 }, { mint: 'a', at: 3, tokens: 1, sol: 0 }, { mint: 'a', at: 11, tokens: -911, sol: 0.1 }] }, tokens: { a: { symbol: 'LM' } } }, { migalha: { c: 1, a: 2 } }), [{ mint: 'c', at: 1, symbol: null }, { mint: 'a', at: 3, symbol: 'LM' }]); assert.deepEqual(r(null), []);
  console.log('Teste das moedas recebidas: ok');
}
{ // 01/01 15:29 (Kerah, LM): moeda nova não é "sem alta", e a checagem da curva é refeita quando ela sai
  const { saiuDaCurva: s } = await import('./analyze.mjs'), c = { ok: true, motivo: 'Na curva da pump.fun (sem liquidez para tirar)' }, vela = (n) => Array.from({ length: n }, (_, i) => [i * 300000, 1, 1.01, 1, 1, 10]);
  assert.deepEqual([s({ seguidaCheck: c, dexId: 'pumpswap' }), s({ seguidaCheck: c, dexId: 'pumpfun' }), s({ seguidaCheck: c, dexId: 'pumpswap', naCurva: true }), s({ seguidaCheck: c }), s({ seguidaCheck: { ok: true, motivo: 'Liquidez de US$ 9' }, dexId: 'pumpswap' }), s({})], [true, false, false, false, false, false]);
  assert.equal(entrySignal(vela(8)).titulo, 'Moeda nova'); assert.equal(entrySignal(vela(8)).fase, 'sem-movimento'); assert.match(entrySignal(vela(20)).msg, /alta de pelo menos 30%/); console.log('Teste da moeda nova e da saída da curva: ok');
}
{ // 01/01 15:30 (Kerah, LM): aviso da moeda recebida com movimento
  const { comMovimento: f, olharRecebidas: o } = await import('./migalha.mjs'), LM = { id: 'L', symbol: 'LM', mcap: 282446, audit: { topHoldersPercentage: 14.05 }, stats5m: { buyVolume: 53734, sellVolume: 48195, numBuys: 1703, numSells: 1919, numTraders: 1352 } }, com = (s, r = {}) => f({ ...LM, ...r, stats5m: { ...LM.stats5m, ...s } });
  assert.match(f(LM).texto, /^Em 5 min: 1703 compras, 1919 vendas, US\$ 54 mil entrando e US\$ 48 mil saindo\. Vale US\$ 282 mil\. 10 maiores donos: 14%\. O robô não comprou\.$/); assert.ok(f(LM).texto.length < 240);
  assert.deepEqual([com({ buyVolume: 3000, sellVolume: 2000 }), com({ numBuys: 40 }), com({ numTraders: 30 }), com({ buyVolume: 20000 }), com({}, { mcap: 1132 }), com({}, { audit: { topHoldersPercentage: 82 } }), com({}, { audit: {} }), f(null)], Array(8).fill(null), 'fraca, pouca gente, saindo dinheiro, concentrada ou sem dado: não avisa');
  const A = {}, av = [], T = 1e12, roda = (x = {}) => o({ G: { L: T - 60000, V: T - 7 * 3600000 }, A, naCarteira: new Set(['L', 'V']), buscar: async (l) => { assert.deepEqual(l, ['L']); return [LM]; }, avisar: async (a) => av.push(a), now: T, ...x }); assert.equal(await roda({ minhas: new Set(['L']) }), 0, 'já comprou'); assert.equal(await roda({ naCarteira: new Set() }), 0); assert.equal(await roda(), 1); assert.equal(await roda(), 0, 'uma vez só'); assert.deepEqual([av.length, av[0].mint], [1, 'L']);
  const w = (await import('node:fs')).readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'); assert.ok(w.indexOf('let naCarteira = new Set()') < w.indexOf('naCarteira = new Set(list.map') && w.indexOf('verRecebidas();\n') > w.indexOf('while (Date.now() < until) {')); console.log('Teste do aviso da moeda recebida: ok');
}
{ // 01/01 15:40: quanto rendeu cada moeda recebida
  const { contaRecebida: f } = await import('./exporta-sim.mjs'), M = await import('./meu-jeito.mjs'), T = 1798826000000 - 1798826000000 % 60000, v = (...p) => p.map((x, i) => [T + (i - 3) * 60000, x, x * 1.02, x * 0.98, x, 3000]);
  const r = f(v(1e-5, 1e-5, 1e-5, 1e-5, 1e-5, 0.6e-5, 1e-5, 2.5e-5, 3e-5, 2e-5), T, M); assert.deepEqual([r.mcap, r.vol5, r.antes, r.topo], [10000, 15000, -42, 203]); assert.ok(r.hoje < -15 && r.m30 < -30 && r.sem > 80, JSON.stringify(r)); assert.deepEqual(f([], T, M), { semVelas: true }); console.log('Teste da conta das recebidas: ok');
}
{ // 01/01 15:44 (Kerah): medir de agora até o pico e da saída até o pico; em Só manual não aparece linha de stop
  const h = (await import('node:fs')).readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), tira = (a, b) => h.slice(h.indexOf(a), h.indexOf(b, h.indexOf(a)));
  const med = new Function('opsT', `${tira('  function medirPico(B, t) {', '  const pctPico =')}; return medirPico;`)((t) => t.ops || []), b = (time, high) => ({ time, high });
  const B = [b(0, 5), b(60, 9), b(120, 4), b(180, 8), b(240, 6)], V = { priceUsd: 5, held: false, history: [{ tokens: 10, at: 10000 }, { tokens: -10, at: 90000 }], ops: [{ fim: 90000, saiu: 10, saida: 4 }] }, m = med(B, V);
  assert.deepEqual([m.pico, m.picoAt, Math.round(m.agora)], [9, 60, 80]); assert.deepEqual([m.saida.pico, m.saida.picoAt, m.saida.pct, m.saida.at], [8, 180, 100, 60], 'a vela da venda (máxima 9) não conta');
  assert.equal(med(B, { priceUsd: 12, history: [] }).noPico, true); assert.equal(med(B, { priceUsd: 5, history: [] }).saida, null); assert.equal(med([], V), null); assert.equal(med(B, { ...V, priceUsd: 5, history: [{ tokens: -10, at: 250000 }] }).saida.pico, 5, 'vendeu na última vela: só o preço de agora');
  assert.equal((h.match(/t\.held && !soMao && !tp\?\.segurar/g) || []).length, 2); console.log('Teste da medição até o pico: ok');
}
{ // 01/01 16:11 (Kerah): moedas do sir.computer, só medição
  const S = await import('./sir.mjs'), T = 1798826880000, mint = 'H85jjTT6ixYy6vNB4N53Zz4tgdhvqgNLqoMk7zeMpump', linha = (o = {}) => { const r = [mint.slice(0, 12), 'project', mint, 'LM', 'Large Meme', 'people who buy every virus coin', T - 500, 'sleeps', null, T, null, 5000, 164.06, 98132, 25, 6, null]; for (const [k, v] of Object.entries(o)) r[k] = v; return r; };
  assert.deepEqual(S.lerLista({ usd: 60, L: [linha({ 1: 'campaign' }), linha({ 2: 'x' }), linha({ 9: null }), linha(), linha({ 9: T + 9e6 }), 'lixo'] }).map((x) => [x.m, x.s, x.mc, x.paga, x.inf, x.at]), [[mint, 'LM', 300000, 164.06, 98132, T]]); assert.deepEqual(S.lerLista(null), []);
  const px = [3, 5, 8, 12, 20, 18, 15, 12, 14, 20, 30, 45, 60, 50, 40, 90, ...Array(60).fill(70)], c = px.map((p, i) => [T + i * 60000, (px[i - 1] ?? 2) * 1e-6, Math.max(p, px[i - 1] ?? 2) * 1.02e-6, Math.min(p, px[i - 1] ?? 2) * 0.98e-6, p * 1e-6, 1000]), R = S.retratos(c, T, T + 76 * 60000), q = Object.fromEntries(R.map((x) => [x.a, x]));
  assert.equal(q[2].mc, 5000); assert.deepEqual([q[5].mc, q[5].v5, q[5].vol, q[5].verdes], [20000, 5000, 5000, 5]); assert.ok(q[5].topo > 340 && q[5].antes < -40 && q[5].r15 < -15 && q[5].sem > 80, JSON.stringify(q[5])); assert.equal(q[10].mc, 20000); assert.ok(!q[60], 'precisa de 30 min de futuro'); assert.deepEqual(S.retratos([], T), []);
  const L = S.lerLista({ usd: 60, L: [linha(), linha({ 2: mint.replace('H8', 'J8'), 12: 0.01, 11: 28 })] }), E = {}; let velas = 0; const d = { espera: async () => {}, velas: async () => { velas++; return c; }, buscar: async (l) => l.map((id) => ({ id, mcap: 43000, holderCount: 4000, audit: { topHoldersPercentage: 14 }, stats5m: { buyVolume: 53000, sellVolume: 48000, numBuys: 1700, numSells: 1900, numTraders: 1352 } })) };
  assert.equal(await S.passado(E, L, d, T + 80 * 60000), 1); assert.equal(velas, 1); assert.equal(Object.values(E.H).filter((x) => x.morta).length, 1); assert.equal(await S.passado(E, L, d, T + 90 * 60000), 0, 'espera 1 h para medir de novo'); assert.equal(await S.passado(E, L, d, T + 7 * 3600000), 1, 'mede de novo completa'); assert.equal(await S.passado(E, L, d, T + 9 * 3600000), 0);
  assert.equal(await S.aoVivo(E, L, d, T + 5.5 * 60000), 1); assert.equal(await S.aoVivo(E, L, d, T + 5.9 * 60000), 0); assert.deepEqual([E.V[mint].I[5].gente, E.V[mint].I[5].e, E.V[mint].I[5].inf], [1352, 53000, 98132]); assert.equal(await S.aoVivo(E, L, d, T + 8 * 60000), 0, 'passou da hora: não inventa');
  const f = (await import('node:fs')).readFileSync(new URL('./sir.mjs', import.meta.url), 'utf8'); assert.ok(!/trader|comprar\(|avisar/.test(f), 'só mede'); console.log('Teste das moedas do sir.computer: ok');
}
{ // 01/01 16:42 (Kerah): teste da onda, compra e venda de ponta a ponta com carteira de mentira
  const S = await import('./onda.mjs'), T = 1798830000000, M1 = 'Mint1', vela = (n, v = 5000, p = 1e-5) => Array.from({ length: n }, (_, i) => [T - (n - i) * 60000, p, p * 1.01, p * 0.99, p, v]);
  assert.deepEqual([S.avaliar(vela(10), 1e-5, T).ok, S.avaliar(vela(10), 1e-5, T).v5], [true, 25000]); assert.equal(S.avaliar(vela(10, 3999), 1e-5, T).ok, false); assert.equal(S.avaliar(vela(10), 4e-6, T).ok, false); assert.ok(S.avaliar([], 1e-5, T).espera); assert.equal(S.avaliar([...vela(10), [T, 1e-5, 1e-5, 1e-5, 1e-5, 9e9]], 1e-5, T).v5, 25000, 'vela aberta não conta');
  const novo = (o = {}) => { const w = new Map(), esc = {}, d = { logs: [], av: [], vend: [], comp: [], px: 1e-5, q: null, log: (s) => d.logs.push(s), avisar: async (x) => d.av.push(x), salvar: () => {}, lista: async () => [{ m: M1, s: 'AAA', at: T - 10.5 * 60000, inf: 900 }], moeda: async () => ({ px: d.px, dec: 6 }), moedas: async (L) => Object.fromEntries(L.map((m) => [m, { px: d.px, dec: 6, cria: d.cria }])), velas: async () => vela(10), ligada: () => true, onda: () => true, esperaDonos: true, golpe: async () => d.gp ?? null, escolhas: async () => esc, segurar: async (m, a) => { if (a == null) { if (esc[m]?.origem === 'onda') delete esc[m]; } else esc[m] = { alvoPct: a, at: T, origem: 'onda' }; }, grupo: async () => new Map(), carteira: async () => [...w].map(([mint, amount]) => ({ mint, amount })), solUsd: async () => 60, saldo: async () => 1, pares: async () => d.par || {}, cotar: async () => d.q ?? d.px * 0.98, esc, w,
    comprar: async (m, sol, teto) => { d.comp.push([m, sol, teto]); if (d.erro) throw new Error(d.erro); w.set(m, (w.get(m) || 0) + 100000); return { sig: 's', outAmount: String(100000 * 1e6) }; }, vender: async (m, f) => { const a = w.get(m); d.vend.push(f); if (f >= 1) w.delete(m); else w.set(m, a * (1 - f)); return { outSol: a * f * d.px * 0.97 / 60 }; }, ...o }; return d; };
  { const d = novo(), E = {}; d.w.set(M1, 50); assert.equal(await S.procurar(E, d, S.O, T), 1); const r = E.compras[0]; assert.deepEqual([r.ok, r.tokens, +r.ent.toFixed(8), d.esc[M1].alvoPct, d.esc[M1].origem], [true, 100000, 0.00001, 1000, 'onda']); assert.ok(Math.abs(d.comp[0][1] * 60 - 1) < 0.001 && Math.abs(d.comp[0][2].sol * 60 - 1.25e-5) < 1e-9, 'US$ 1 e teto de 25%'); assert.equal(await S.procurar(E, d, S.O, T), 0, 'uma vez por moeda'); assert.match(d.av[0].titulo, /comprou AAA \(1 de 10\)/);
    let t = T + 30000; const anda = async (px, n = 2, q = null) => { d.px = px; d.q = q; for (let i = 0; i < n; i++) { t += 4000; await S.cuidar(E, d, S.O, t); } }; await anda(6e-6, 4); await anda(1e-6, 4); assert.equal(d.vend.length, 0, 'caiu 90%: segura'); assert.equal(r.fundo, -90); assert.equal(r.tokens, 100000, 'centavos recebidos antes não contam');
    await anda(4.3e-5, 1); assert.equal(d.vend.length, 0, 'uma leitura só não vende'); await anda(2e-5, 1); await anda(4.3e-5, 3, 2e-5); assert.equal(d.vend.length, 0, 'preço falso: a cotação não confirma'); await anda(4.3e-5, 1); assert.equal(d.vend.length, 1); assert.ok(Math.abs(d.vend[0] - 0.5) < 0.001 && r.metade && !r.fim); await anda(4.5e-5, 4); assert.equal(d.vend.length, 1, 'metade só uma vez'); await anda(6.2e-5, 2); assert.equal(d.vend.length, 2); assert.ok(r.fim && r.r > 380 && r.r < 440, String(r.r)); assert.ok(d.w.get(M1) === undefined || d.w.get(M1) < 60); assert.match(d.av.at(-1).texto, /Resultado final: \+4\d\d%/); }
  { const d = novo(), E = {}; await S.procurar(E, d, S.O, T); let t = T + 30000; d.px = 7e-5; for (let i = 0; i < 2; i++) { t += 4000; await S.cuidar(E, d, S.O, t); } assert.deepEqual(d.vend, [1], 'pulou direto para +600%: vende tudo'); }
  { const d = novo(), E = {}; await S.procurar(E, d, S.O, T); let t = T + 30000; d.par = { [M1]: { liq: 10000, px: 1e-5, par: 'P' } }; await S.cuidar(E, d, S.O, t); d.px = 3e-6; d.par = { [M1]: { liq: 5477, px: 3e-6, par: 'P' } }; for (let i = 0; i < 3; i++) await S.cuidar(E, d, S.O, t += 13000); assert.equal(d.vend.length, 0, 'preço caindo não é liquidez tirada'); d.par = { [M1]: { liq: 2000, px: 3e-6, par: 'P' } }; await S.cuidar(E, d, S.O, t += 13000); assert.equal(d.vend.length, 0); await S.cuidar(E, d, S.O, t += 13000); assert.deepEqual(d.vend, [1]); assert.match(E.compras[0].por, /tiraram 6\d% da liquidez/); }
  { const d = novo(), E = {}; await S.procurar(E, d, S.O, T); d.esc[M1] = { alvoPct: 300, at: T }; await S.cuidar(E, d, S.O, T + 9000); assert.ok(E.compras[0].solta); d.px = 9e-5; await S.cuidar(E, d, S.O, T + 19000); await S.cuidar(E, d, S.O, T + 29000); assert.equal(d.vend.length, 0, 'ela mudou o modo: quem cuida é a vigia'); }
  { const d = novo({ ligada: () => false }), E = {}; assert.equal(await S.procurar(E, d, S.O, T), 0); assert.match(E.vistas[M1].por, /desligada/); const b = novo({ erro: 'Jupiter sem rota' }), F = {}; await S.procurar(F, b, S.O, T); assert.deepEqual([S.feitas(F).length, b.esc[M1]], [0, undefined]); await S.procurar(F, b, S.O, T + 9000); assert.equal(b.comp.length, 1, 'não insiste'); const g = novo({ grupo: async () => new Map([[M1, 'BANTHROPIC']]) }), G = {}; assert.equal(await S.procurar(G, g, S.O, T), 0); const h = novo(), H = {}; h.w.set(M1, 90000); assert.equal(await S.procurar(H, h, S.O, T), 0); }
  { const d = novo({ erro: 'sem confirmação em 90 s' }), E = {}; await S.procurar(E, d, S.O, T); let t = T + 95000; for (let i = 0; i < 3; i++) await S.cuidar(E, d, S.O, t += 21000); assert.deepEqual([E.compras[0].ok, S.feitas(E).length], [false, 0], 'não apareceu na carteira: não conta nas 10'); }
  { const d = novo(), E = { compras: Array.from({ length: 10 }, (_, i) => ({ mint: `x${i}`, symbol: `X${i}`, at: T - 7 * 3600000, usd: 1, sol: 0.0167, tokens: 1, ent: 1, ok: true, agora: i ? -90 : 200, ...(i === 1 ? { fim: T, saiu: 0.0668, r: 300 } : {}) })) }; assert.equal(await S.procurar(E, d, S.O, T), 0, 'parou em 10'); assert.equal(await S.fechar(E, d, S.O, T), true); assert.equal(S.resumo(E).usd, 7.8); assert.match(d.av.at(-1).titulo, /US\$ 10 viraram US\$ 7,8/); assert.equal(await S.fechar(E, d, S.O, T), false); }
  assert.deepEqual([S.fatia({ tokens: 100 }, 100, true), S.fatia({ tokens: 100 }, 400, true), S.fatia({ tokens: 100, metade: 1 }, 50, false), S.fatia({ tokens: 100, metade: 1 }, 350, false)], [0.5, 0.125, 1, 50 / 350], 'compra dela da mesma moeda fica de fora');
  { // 17:34 (PUMP): carteira de despejo entre os donos
    const g = '1 carteira de despejo de golpes anteriores (MiaoMiao) com 4,0% desta moeda', a = novo({ gp: g }), A = {}; assert.equal(await S.procurar(A, a, S.O, T), 0); assert.match(A.vistas[M1].por, /MiaoMiao/);
    const z = novo({ golpe: async () => { throw new Error('fora'); } }), Z = {}; assert.equal(await S.procurar(Z, z, S.O, T), 0); assert.deepEqual([z.comp.length, Z.vistas[M1]], [0, undefined], 'sem ler os donos não compra e tenta de novo');
    const d = novo(), E = {}; await S.procurar(E, d, S.O, T); await S.cuidar(E, d, S.O, T + 30000); assert.equal(d.vend.length, 0); d.gp = g; await S.cuidar(E, d, S.O, T + 52000); assert.deepEqual(d.vend, [1], 'apareceu depois: vende tudo'); assert.match(E.compras[0].por, /MiaoMiao/);
    const v = novo(), V = {}; await S.procurar(V, v, S.O, T); v.gp = 'Dev já fez golpe antes (X): está na lista negra'; await S.cuidar(V, v, S.O, T + 30000); assert.equal(v.vend.length, 0, 'dev antigo só barra a compra'); }
  { const d = novo({ onda: () => false }), E = {}; assert.equal(await S.procurar(E, d, S.O, T), 0); assert.deepEqual([d.comp.length, Object.keys(E.vistas).length], [0, 0], 'só compra com o botão ligado por ela'); assert.throws(() => S.salvarOnda('sim')); const P = S.paraPainel({ compras: [{ symbol: 'A', mint: 'm', at: 1, ok: true, sig: 'x', sol: 0.02, usd: 1, tokens: 5, agora: 50 }] }, S.O, true, true, T); assert.deepEqual([P.n, P.vale, P.pct, JSON.stringify(P).includes('tokens')], [1, 1.5, 50, false]); }
  const fs = await import('node:fs'), w = fs.readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'), tr = fs.readFileSync(new URL('./trader.mjs', import.meta.url), 'utf8'); assert.ok(/origem === 'onda'\) return;/.test(w) && w.indexOf('if (SEGt.alvoPct === MANUAL)') > 0); assert.ok(/taxaMax = 2_000_000/.test(tr) && /taxaMax = 5_000_000/.test(tr)); console.log('Teste da onda (compra e venda): ok');
}
{ // 01/01 16:55 (GOD): recebida de graça que ela compra depois volta para a vigia na hora
  const { compradas: c } = await import('./migalha.mjs'), P = new Set(['G', 'X']), Q = { G: 172, X: 500, FOI: 9 }, px = { G: 0.0001, X: 0.00001 };
  assert.deepEqual(c([{ mint: 'G', amount: 172 }, { mint: 'X', amount: 500 }], P, Q, {}), [], 'nada mudou'); assert.equal(Q.FOI, undefined);
  assert.deepEqual(c([{ mint: 'G', amount: 10171 }, { mint: 'X', amount: 900 }], P, Q, {}), [], 'sem preço: tenta na próxima'); assert.equal(Q.G, 172);
  assert.deepEqual(c([{ mint: 'G', amount: 10171 }, { mint: 'X', amount: 900 }], P, Q, px), ['G'], 'só a comprada; outro tiquinho não conta'); assert.equal(Q.X, 900);
  assert.deepEqual(c([{ mint: 'N', amount: 9999 }], new Set(['N']), Q, { N: 1 }), [], 'primeira leitura só guarda');
  const w = (await import('node:fs')).readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'); assert.ok(w.indexOf('held = held.filter((t) => !COMPROU[t.mint])') < w.indexOf('const pouco = new Set(') && w.indexOf('for (const m of compradas(') < w.indexOf('const meus = new Set([...Object.keys(COMPROU)')); console.log('Teste da recebida que ela comprou: ok');
}
{ // 01/01 17:49 (LORD): o aviso chega na vigia em segundos e a Miao vende tudo
  const A = await import('./aviso-vivo.mjs'), { despejoVende: dv } = await import('./jeito.mjs'), fs = await import('node:fs'), os = await import('node:os'), pt = await import('node:path'), d = fs.mkdtempSync(pt.join(os.tmpdir(), 'faro-av-')), e0 = process.env.FARO_PUSH_DIR, g0 = process.env.GITHUB_ACTIONS; process.env.FARO_PUSH_DIR = d; delete process.env.GITHUB_ACTIONS;
  const g = (n) => `2 carteiras de despejo de golpes anteriores (${n}) com 6,2% desta moeda`, T = Date.now(), al = (n, at) => ({ alerts: [{ id: 'lista-negra', level: 'danger', msg: g(n), at }] });
  assert.equal(A.anotar({ mint: 'X', held: false, safety: {} }), false); assert.equal(A.anotar({ mint: 'L', held: true, safety: al('MiaoMiao', T), raiox: { nota: 30 } }, T), true);
  const t = { mint: 'L', raiox: { nota: 80 } }, v = { mint: 'L' }; assert.equal(A.juntar([t], A.ler(), () => T - 9000).length, 1); assert.equal(t.raiox.nota, 30); assert.equal(A.juntar([t], A.ler(), () => T - 9000).length, 0, 'uma vez só'); assert.equal(A.juntar([v], A.ler(), () => T + 5000).length, 0, 'aviso de antes da compra não entra');
  assert.match(A.miao(t, null, T - 9000, dv), /MiaoMiao/); assert.equal(A.miao({ safety: al('ECHO', T) }, null, T - 9000, dv), null, 'ECHO sozinha não vende'); assert.equal(A.miao({ safety: al('MiaoMiao', T - 99000) }, null, T, dv), null); assert.match(A.miao({ safety: al('MiaoMiao', T - 99000) }, { at: T + 5000, msg: g('MiaoMiao') }, T, dv), /Miao/, 'já estava antes da compra: a vigia lê de novo e vende'); assert.equal(A.miao({}, null, T, dv), null);
  if (e0 == null) delete process.env.FARO_PUSH_DIR; else process.env.FARO_PUSH_DIR = e0; if (g0 != null) process.env.GITHUB_ACTIONS = g0;
  const w = fs.readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'), r = w.slice(w.indexOf('async function radarSaida(')); assert.ok(r.indexOf('despejoDe(t)') < r.indexOf('if (V?.kerah)') && r.indexOf('if (seguraPainel(t)) return;') < r.indexOf('despejoDe(t)'), 'Segurar e Só manual seguem dela'); console.log('Teste do aviso na hora: ok');
}
{ // 01/01 18:00 (Hemmy): compra armada por mais minutos depois da 1ª verde
  const Q = await import('./meu-jeito.mjs'), T = 1798830000000 - 1798830000000 % 60000, q = []; let p = 20e-6, t = T; const vela = (ab, max, min, f, v = 4000) => { for (const [o, c, hi, lo] of [[ab, min, Math.max(ab, min), min], [min, max, max, min], [max, (max + f) / 2, max, Math.min(max, f)], [(max + f) / 2, f, Math.max(max, f) === max ? (max + f) / 2 : f, Math.min((max + f) / 2, f)]]) { q.push([t, o * 1e-6, Math.max(hi, o, c) * 1e-6, Math.min(lo, o, c) * 1e-6, c * 1e-6, v / 4]); t += 15000; } };
  vela(8, 12, 8, 12); vela(12, 20, 12, 20); vela(20, 20, 15, 15); vela(15, 15, 11, 11); vela(11, 13, 10.8, 12.8); vela(12.8, 13, 12.2, 12.4, 2000); vela(12.4, 14.5, 12.4, 14.4, 9000); for (let i = 0; i < 12; i++) vela(14.4 + i * 2, 16.4 + i * 2, 14.4 + i * 2, 16.4 + i * 2);
  const r = Q.simularJanela(q, Q.J, t), h = Q.simularVol(q, Q.J, t, [{ id: 'durante' }]).durante; assert.equal(r.j1p30, undefined, 'hoje perde a entrada'); assert.equal(h, undefined, 'igual à regra de hoje'); assert.ok(r.j2p30?.[0] > 30 && r.j3p30?.[0] > 30, JSON.stringify(r)); assert.equal(r.r3p30, undefined, 'só reentrada: a 1ª compra é como hoje'); assert.deepEqual(Object.keys(Q.JAN), Q.VAR14.map((x) => x.id)); console.log('Teste da compra armada por mais minutos: ok');
}
{ // 01/01 18:06 (Parasite): motivo da venda em português claro
  const { claro } = await import('./push.mjs'); assert.equal(claro('Motivo: 1 carteira de despejo de golpes anteriores (MiaoMiao) com 1,5% desta moeda. Fim'), 'Motivo: a MiaoMiao, carteira que compra cedo e despeja em cima, está entre os donos com 1,5% da moeda. Fim');
  assert.match(claro('2 carteiras de despejo de golpes anteriores (MiaoMiao; SHEEP) com 6,2% desta moeda'), /^MiaoMiao e SHEEP, carteiras que compram cedo .* 6,2% da moeda$/); assert.equal(claro('stop de -15%'), 'stop de -15%'); console.log('Teste do motivo claro: ok');
}
{ // 01/01 18:12 (Parasite): medir quanto pesa a carteira de despejo, por %
  const D = await import('./despejo.mjs'), fs = await import('node:fs'), os = await import('node:os'), path = (await import('node:path')).default, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desp-')), antes = process.env.FARO_ESTADO; process.env.FARO_ESTADO = dir; const T = 1798830000000, G = (p) => `1 carteira de despejo de golpes anteriores (MiaoMiao) com ${p}% desta moeda`;
  const gh = process.env.GITHUB_ACTIONS; delete process.env.GITHUB_ACTIONS; try {
    assert.equal(D.anotar('A', null, T), true); assert.equal(D.anotar('A', null, T + 300000), false, 'igual não repete'); assert.equal(D.anotar('A', G('1,5'), T + 600000), true); assert.equal(D.anotar('A', G('0,9'), T + 900000), true); assert.equal(D.anotar('B', 'Dev já fez golpe antes (X): está na lista negra', T), false); assert.equal(D.anotar('C', null, T), true);
    const c = D.casos(fs.readFileSync(D.ANOTA(), 'utf8'), []); assert.deepEqual(c.map((x) => [x.m, x.at, x.p, x.ult]), [['A', T + 600000, 1.5, 0.9], ['C', T, 0, 0]], 'conta da 1ª vez em que ela aparece');
    const v = []; for (let i = -20; i < 420; i++) { const p = i < 10 ? 1e-5 : i < 20 ? 5e-6 : 3e-5; v.push([T + i * 60000, p, p, p, p, 100]); } const m = D.medir(v, T, T + 361 * 60000); assert.deepEqual([m.mc, m[5], m[15], m[60]], [10000, [0, 0, 0], [-50, 0, -50], [200, 200, -50]]); assert.equal(D.medir(v, T + 9e7, T + 9.1e7), null, 'sem negócio na hora não mede');
    const E = {}, n = await D.passo(E, { velas: async () => v, espera: async () => {} }, T + 400 * 60000, 500, []); assert.equal(n, 2); assert.equal(E.S['0'].n, 1); assert.equal(E.S['0'].dobrou, 1); assert.equal(E.S['1 a 2'].n, 1); assert.equal(await D.passo(E, { velas: async () => { throw new Error('não devia ler'); }, espera: async () => {} }, T + 401 * 60000, 500, []), 0, 'terminada não lê de novo');
  } finally { if (antes == null) delete process.env.FARO_ESTADO; else process.env.FARO_ESTADO = antes; if (gh != null) process.env.GITHUB_ACTIONS = gh; } console.log('Teste do peso da carteira de despejo: ok');
}
{ // 01/01 18:50: pausa das compras do perfil Kerah
  const Q = await import('./jeito.mjs'), c = '2027-01-01T18:50:00-03:00', C = Date.parse(c); assert.equal(Q.pausada(null, c), C); assert.equal(Q.pausada({ on: false, at: C + 1 }, c), null, 'o botão mais novo religa'); assert.equal(Q.pausada({ on: false, at: C - 1 }, c), C, 'botão antigo não religa'); assert.equal(Q.pausada({ on: true, at: C + 5 }, c), C + 5); assert.equal(Q.pausada(null, ''), null); console.log('Teste da pausa das compras: ok');
}
{ // 01/01 19:05: custo de verdade
  const K = await import('./custo-real.mjs'), tb = (i, q) => ({ accountIndex: i, owner: 'W', mint: 'M', uiTokenAmount: { uiAmountString: String(q) } }), tx = (pre, post, a, b, t) => ({ blockTime: t, transaction: { message: { accountKeys: [{ pubkey: 'W' }, { pubkey: 'C' }] } }, meta: { fee: 2000000, preBalances: pre, postBalances: post, preTokenBalances: a, postTokenBalances: b } });
  const B = K.lerTx(tx([1e9, 0], [913960720, 2039280], [], [tb(1, 100)], 1000), 'W'), V = K.lerTx(tx([913960720, 2039280], [981960720, 2039280], [tb(1, 100)], [tb(1, 0)], 1100), 'W'); assert.deepEqual([B.m, B.q, B.sol, B.taxa, B.aluguel], ['M', 100, -0.08603928, 0.002, 0.00203928]); assert.equal(V.sol, 0.068);
  const o = K.juntar([{ ok: true, mint: 'M', symbol: 'X', at: 1000000, usd: 5, sol: 0.082, solSaida: 0.07, r: -14.6 }], [B, V])[0]; assert.deepEqual([o.pagou, o.volta, o.real, o.moedas], [0.086039, 0.068, -21, 0]); console.log('Teste do custo de verdade: ok');
}
{ // 01/01 19:28 (FROQ): idade do nascimento de verdade
  const { nascDe } = await import('./forca.mjs'); assert.equal(nascDe({ criada: 900 }, { primeira: 950, nascJup: 100 }), 100); assert.equal(nascDe({ criada: 900 }, { primeira: 950 }), 900); assert.equal(nascDe({}, { primeira: 950 }), 950); console.log('Teste da idade no sinal: ok');
}
{ // 01/01 19:45: simulação separa os dois cortes
  const N = await import('./ensaio.mjs'), S = { desde: 1, compras: [{ r: 20, fim: 5, segundo: 30, idade: 12, usd: 5 }, { r: -20, fim: 5, segundo: 12, idade: 12, usd: 5 }, { r: -20, fim: 5, segundo: 30, idade: 90, usd: 5 }, { r: 50, fim: 5, segundo: 30 }] }; assert.deepEqual(N.placarCorte(S), { com: { n: 1, lucro: 1, usd: 1 }, fora: { n: 2, lucro: 0, usd: -2 } }); console.log('Teste dos cortes na simulação: ok');
}
{ // 01/01 20:10: prova de 20 compras simuladas com os cortes
  const N = await import('./ensaio.mjs'), S = {}, x = (i, r, seg = 30) => ({ mint: `M${i}`, symbol: `S${i}`, at: i, r, usd: 5, segundo: seg, idade: 10 }); assert.equal(N.anotarProva(S, x(0, 10, 12)), false, 'apressada não conta'); for (let i = 1; i <= 25; i++) N.anotarProva(S, x(i, i % 2 ? 20 : -20)); N.anotarProva(S, x(1, 20)); assert.deepEqual(N.placarProva(S), { n: 20, meta: 20, lucro: 10, usd: 0 });
  const T = Date.now(), A = [], E2 = { desde: 1, prova: S.prova.slice(0, 19), compras: [{ ...x(99, null), ok: true, at: T - 60000, px: 1 }] }; await N.olhar(E2, { precos: async () => ({ M99: 0.5 }) }, async (t) => { A.push(t); }, () => {}, T); assert.equal(A.filter((t) => t.chave === 'ensaio-prova20').length, 1); assert.equal(E2.prova.length, 20); console.log('Teste da prova de 20 simuladas: ok');
}
{ // 01/01 20:12: valor por compra escolhido no painel
  const Q = await import('./jeito.mjs'), c = { usd: 5, usdAlto: 10, bancaAlta: 100 }; assert.equal(Q.valorCompra({ banca: 120 }, Q.comValor(c, null)), 10, 'sem escolha, como antes'); assert.equal(Q.valorCompra({ banca: 120 }, Q.comValor(c, 2)), 2, 'escolhido vale sempre'); assert.equal(Q.comValor({ ...c, teste: {} }, 2).usd, 5); assert.equal(Q.valorEscolhido({ usd: 7 }), null); assert.equal(Q.valorEscolhido({ usd: 3 }), 3); assert.throws(() => Q.salvarValor(50), /fora da lista/); console.log('Teste do valor por compra: ok');
}
{ // 01/01 20:57 (WAR): queda por pavio ou por fechamento
  const Q = await import('./meu-jeito.mjs'), T = 1798830000000 - 1798830000000 % 60000, k = (i, o, h, l, c) => [T + i * 60000, o, h, l, c, 1000, T + (i + 1) * 60000], v = [k(0, 2, 5, 2, 4.7), k(1, 4.7, 36, 4, 33), k(2, 33, 43, 7.6, 32.8), k(3, 32.8, 45, 26, 41)].map((x) => x.map((y, i) => (i > 0 && i < 5 ? y * 1e-6 : y)));
  assert.equal(Q.armar(v), 'fora', 'pelo pavio sairia'); assert.notEqual(Q.armar(v, { ...Q.J, porCorpo: true }), 'fora', 'pavio que voltou não conta'); assert.equal(Q.armar([...v, k(4, 41, 41, 9, 10).map((y, i) => (i > 0 && i < 5 ? y * 1e-6 : y))], { ...Q.J, porCorpo: true }), 'fora', 'fechou 60% abaixo: fora'); { const w = [k(0, 1, 1, 1, 1), k(1, 1, 1, 1, 1), k(2, 1, 1, 1, 1), k(3, 1, 2, 1, 1.5)]; w[3][5] = 900; assert.deepEqual(Q.pavioVolume(w, 3), { p: 50, alto: false }); w[3][5] = 1100; assert.equal(Q.pavioVolume(w, 3).alto, true); } { const w = [[0, 1, 3, 1, 2, 100], [1, 2, 4, 2, 3, 100], [2, 3, 4, 1, 4, 100], [3, 4, 6, 4, 5, 300]]; assert.deepEqual(Q.retratoPavios(w, 3), [50, 2, 3, 0, 1, 1, 3, 1.67, 0, null, 0, null]); const z = [[0, 4, 6, 4, 6, 9], [1, 6, 6, 5, 5, 9], [2, 5, 5, 2, 2.5, 9], [3, 2.5, 4, 2.5, 3.75, 9]]; assert.deepEqual(Q.retratoPavios(z, 3).slice(8), [50, 50, 2, 1.67]); } { const z = (...L) => L.map(([o, h, l, c, v], i) => [T + i * 60000, o * 1e-6, h * 1e-6, l * 1e-6, c * 1e-6, v, T + (i + 1) * 60000]), ini = [[6, 10, 6, 10, 900], [10, 20, 10, 20, 900], [20, 20, 12, 12, 900]], x = [18, 18, 18, 18, 1];
    const f = Q.duasVerdes(z(...ini, [12, 14.2, 11.8, 14, 900], [14, 18.2, 13.9, 18, 1500], x), 5); assert.equal(f.forte, true); assert.deepEqual(f.ret.slice(0, 3), [83, 93, 75]); const d = Q.duasVerdes(z(...ini, [12, 14, 10.5, 12.1, 900], [12.1, 14, 10.5, 12.3, 1500], x), 5); assert.equal(d.forte, false, 'indecisas não confirmam'); assert.equal(Q.duasVerdes(z(...ini, [12, 14, 11, 11.5, 900], [11.5, 14, 11, 13, 900], x), 5), null, 'precisa de duas verdes'); } console.log('Teste da queda por pavio: ok');
}
{ // 01/01 21:25 (FROQ): moeda parada que acordou
  const W = await import('./despertar.mjs'), T = 1798840000000, H = 3600000, par = (x = {}) => ({ baseToken: { address: 'F', symbol: 'FROQ' }, priceUsd: '0.000017', marketCap: 17000, liquidity: { usd: 6000 }, volume: { m5: 2300, h1: 3600 }, txns: { m5: { buys: 60, sells: 30 } }, priceChange: { m5: 22, h1: 40 }, ...x });
  assert.equal(W.acordou(par(), T - 28 * H, T).antes, 118); assert.equal(W.acordou(par(), T - H, T), null, 'nova não é parada'); assert.equal(W.acordou(par({ volume: { m5: 2300, h1: 30000 } }), T - 28 * H, T), null, 'já vinha andando'); assert.equal(W.acordou(par({ txns: { m5: { buys: 30, sells: 60 } } }), T - 28 * H, T), null);
  { const c = par({ dexId: 'pumpfun' }); delete c.liquidity; assert.ok(W.acordou(c, T - 28 * H, T), 'na curva não vem liquidez'); const E = {}; await W.volta(E, [['F', 'FROQ', T - 28 * H, 'aguardando']], { log() {}, espera: async () => {}, pares: async () => [c] }, T); assert.equal(E.lidas, 1); assert.equal(E.ev.length, 1); }
  const tk = { F: { mint: 'F', symbol: 'FROQ', status: 'aguardando', firstSeen: T - 28 * H }, B: { mint: 'B', status: 'aguardando', bloqueado: true, firstSeen: T }, V: { mint: 'V', status: 'aguardando', firstSeen: T - 80 * H }, R: { mint: 'R', status: 'reprovada', firstSeen: T } }; assert.deepEqual(W.daLista(tk, T).map((x) => x[0]), ['F']);
  const E = {}, G = []; let px = '0.000017'; const d = { log: (x) => G.push(x), espera: async () => {}, pares: async () => [par({ priceUsd: px })] }; await W.volta(E, W.daLista(tk, T), d, T); assert.equal(E.ev.length, 1); assert.deepEqual(E.pedidas, [['F', 'FROQ']]); assert.match(G[0], /ACORDOU: FROQ/); assert.equal(E.ev[0].s, 'FROQ'); px = '0.000034'; await W.volta(E, W.daLista(tk, T), d, T + 5 * 60000); assert.equal(E.ev.length, 1, 'não repete'); assert.deepEqual(E.ev[0].R[5], [100, 100, 0]); console.log('Teste da moeda que acordou: ok');
}
{ // 01/01 21:35: a que acordou volta para o Ranking
  const K = await import('./ranking.mjs'), T = 1798840000000, H = 3600000, E = {}; const ac = [{ m: 'F', s: 'FROQ', at: T - 60000, visto: T - 29 * H }, { m: 'G', s: 'G', at: T - 25 * H, visto: T - 60 * H }];
  K.juntar(E, { acordadas: ac }, T); assert.deepEqual(Object.keys(E.m), ['F']); Object.assign(E.m.F, { u: T, p: 1, mc: 20000, g: [20, 30, 0, 0], v: [2000, 3000, 0, 0], b: [60, 90, 0, 0], x: [20, 40, 0, 0], e: [1, 1] }); const o = K.montar(E, T); assert.equal(o.moedas[0].m, 'F'); assert.equal(o.moedas[0].ac, T - 60000);
  K.juntar(E, {}, T + 25 * H); assert.equal(Object.keys(E.m).length, 0); console.log('Teste da acordada no Ranking: ok');
}
{ // 02/01 00:14 (Bloodchain): caiu mais de 60% e voltou perto do topo
  const R = await import('./meu-jeito.mjs'), T = 1798858020000, K=[[2.6,7.94,12081],[7.94,10.18,16819],[10.18,10.6,9206],[10.6,13.2,4184],[13.2,5.17,7933],[5.17,5.45,4549],[5.45,8.38,2395],[8.38,13.59,4872],[13.59,13.37,2608],[13.37,9.23,3061],[9.23,8.77,2768],[8.77,7.28,1958],[7.28,5.79,1959],[5.79,6.35,2742],[6.35,7.0,4927],[7.0,7.5,4900],[7.5,9,4600],[9,12,4600],[12,15,2600],[15,18,2600],[18,13,3000],[13,12,1000]], vel = (L) => L.flatMap(([a, c, v], k) => [0, 1, 2, 3].map((z) => { const p = (y) => (a + (c - a) * y / 4) * 1e-6; return [T + k * 60000 + z * 15000, p(z), Math.max(p(z), p(z + 1)), Math.min(p(z), p(z + 1)), p(z + 1), v / 4]; }));
  const o = R.simularRecupera(vel(K)); assert.equal(o.hoje, undefined); assert.equal(o.volta50.length, 1); assert.ok(o.volta50[0] > 50); assert.deepEqual(o.volta90, o.volta50);
  const naoVolta = K.slice(0, 6).concat([[5.45, 5, 900], [5, 5.6, 4000], [5.6, 6.1, 4000], [6.1, 6.3, 4000]]); assert.deepEqual(R.simularRecupera(vel(naoVolta)), {}); console.log('Teste da que caiu 60% e voltou: ok');
}
{ // 02/01 00:44: limite acima da 1ª verde
  const R = await import('./meu-jeito.mjs'), T = 1798858020000, K = [[3, 10, 9000], [10, 7, 3000], [7, 6, 3000], [6, 7, 4000]], q = K.flatMap(([a, c, v], k) => [0, 1, 2, 3].map((z) => { const p = (y) => (a + (c - a) * y / 4) * 1e-6; return [T + k * 60000 + z * 15000, p(z), Math.max(p(z), p(z + 1)), Math.min(p(z), p(z + 1)), p(z + 1), v / 4]; }));
  const t4 = T + 4 * 60000; q.push([t4, 9.4e-6, 9.6e-6, 9.3e-6, 9.5e-6, 2000]); for (let k = 1; k < 80; k++) { const p = (9.5 + k * 0.2) * 1e-6; q.push([t4 + k * 15000, p, p + 2e-7, p, p + 2e-7, 1500]); }
  const o = R.simularLimite(q, R.J, q.at(-1)[0] + 15000); assert.equal(o.l25, undefined, JSON.stringify(o)); assert.equal(o.l40.length, 1); assert.ok(o.l40[0] > 20); assert.deepEqual(o.fx40, o.l40); console.log('Teste do limite de corrida: ok');
}
{ // 02/01 06:53: vermelhas seguidas
  const R = await import('./meu-jeito.mjs'), L = (x) => x.map(([a, c], i) => [i, a, Math.max(a, c), Math.min(a, c), c]); assert.deepEqual(R.sequencias(L([[1, 5], [5, 4], [4, 3], [3, 3.2], [3.2, 2], [2, 2], [2, 4], [4, 3]])), [0, 1, 2, 2, 3, 3, 0, 1]);
  const T = 1798858020000, K = [[3, 10, 9000], [10, 8, 3000], [8, 6.5, 3000], [6.5, 7.5, 4000], [7.5, 9, 6000], [9, 8.9, 900], [8.9, 8.8, 900], [8.8, 8.7, 900], [8.7, 8.6, 900], [8.6, 8.5, 900], [8.5, 3, 900]], q = K.flatMap(([a, c, v], k) => [0, 1, 2, 3].map((z) => { const p = (y) => (a + (c - a) * y / 4) * 1e-6; return [T + k * 60000 + z * 15000, p(z), Math.max(p(z), p(z + 1)), Math.min(p(z), p(z + 1)), p(z + 1), v / 4]; }));
  const o = R.simularVermelhas(q, R.J, q.at(-1)[0] + 15000); assert.ok(o.hoje[0] < -15, JSON.stringify(o)); assert.ok(o.s5[0] > o.hoje[0]); assert.ok(o.s3[0] > o.hoje[0]); assert.deepEqual(o.e2, o.hoje); assert.ok(o.comum || o.boa); console.log('Teste das vermelhas seguidas: ok');
}
{ // 02/01 07:16: tempo de vida e entrada por idade
  const R = await import('./meu-jeito.mjs'), T = 1798858020000, mk = (P) => P.map((p, k) => { const a = P[k - 1] ?? p; return [T + k * 60000, a * 1e-6, Math.max(a, p) * 1e-6, Math.min(a, p) * 1e-6, p * 1e-6, 500]; });
  const ruim = R.simularTempo(mk([5, 20, 30, 20, 12, 5, 4, 3, 3, 3, 3, 3]), R.J, T + 360 * 60000); assert.deepEqual([ruim.alto, ruim.pico, ruim.morte, ruim.x3, ruim.x10, ruim.t10], [[30], [2], [5], [1], [0], undefined]);
  const boa = R.simularTempo(mk([5, 8, 9, 10, 12, 14, 16, 18, 20, 25, 30, 40, 60, 90]), R.J, T + 14 * 60000); assert.equal(boa.morte, undefined); assert.equal(boa.x5[0], 1); assert.ok(boa.t5[0] > 50 && boa.t5[1] > 400 && boa.t10[1] > 200); assert.equal(boa.x30, undefined); 
  { // 07:29: folga do stop e volta depois dele. Cai, entra na 2ª verde, leva stop, e a verde seguinte tem volume
    const K = [[3, 10, 9000], [10, 8, 3000], [8, 6.5, 3000], [6.5, 7.5, 4000], [7.5, 9, 6000], [9, 7.2, 5000], [7.2, 6.4, 2000], [6.4, 7.4, 6000], [7.4, 9, 6000], [9, 12, 6000], [12, 16, 6000], [16, 20, 6000]], qv = K.flatMap(([a, c, v], k) => [0, 1, 2, 3].map((z) => { const p = (y) => (a + (c - a) * y / 4) * 1e-6; return [T + k * 60000 + z * 15000, p(z), Math.max(p(z), p(z + 1)), Math.min(p(z), p(z + 1)), p(z + 1), v / 4]; }));
    const o = R.simularFolgaVolta(qv, R.J, T + 12 * 60000); assert.ok(o.k0s15[0] < -15, JSON.stringify(o)); assert.ok(o.k0s30[0] > 50); assert.ok(o.r15[0] > 50); assert.ok(o.rt[0] > 0 && o.rt[0] <= 3); assert.ok(o.rs[0] > 100); assert.ok(o.a3s15 && o.alto); }
  console.log('Teste do tempo de vida: ok');
}
{ // 02/01 07:36: 2ª verde aberta ou fechada
  const R = await import('./meu-jeito.mjs'), T = 1798858020000, K = [[3, 10, 9000], [10, 8, 3000], [8, 6.5, 3000], [6.5, 7.5, 4000], [7.5, 9, 6000], [9, 11, 6000], [11, 14, 6000], [14, 18, 6000]], q = K.flatMap(([a, c, v], k) => [0, 1, 2, 3].map((z) => { const p = (y) => (a + (c - a) * y / 4) * 1e-6; return [T + k * 60000 + z * 15000, p(z), Math.max(p(z), p(z + 1)), Math.min(p(z), p(z + 1)), p(z + 1), v / 4]; }));
  const o = R.simularAberta(q, R.J, T + 8 * 60000); assert.equal(o.aberta.length, 1, JSON.stringify(o)); assert.ok(o.aberta[0] > o.fecha[0] && o.fecha[0] > 20); assert.deepEqual([o.pa, o.pf], [o.aberta, o.fecha]); assert.deepEqual(o.fechaVol, o.fecha); console.log('Teste da 2ª verde aberta ou fechada: ok');
}
{ // 02/01 00:12: baleias em 15 dias de tops
  const B = await import('./estudo-baleias.mjs'), t = (w, sol, r) => ({ wallet: w, cost_basis_sol: sol, realized_sol: r, unrealized_sol: 0, total_buy_count: 2, total_sell_count: 1, tags: ['whale'] });
  assert.deepEqual(B.baleiasDe([t('A', 20, 5), t('B', 5, 50)], 100).map((x) => x[0]), ['A']);
  const T = { m1: [t('A', 20, 5), t('B', 15, 3)], m2: [t('A', 30, -2)], m3: [t('B', 20, 1)] }, E = { moedas: [{ m: 'm1', top: 1 }, { m: 'm2', top: 1 }, { m: 'm3', top: 0 }] }; let bate = true;
  await B.rodar({ E, solUsd: 100, pausa: 0, salvar: () => {}, log: () => {}, buscar: async (m) => { if (m === 'm2' && bate) throw new Error('HTTP 429'); return T[m]; } }); assert.equal(E.pronto, false); assert.equal(E.R.length, 1);
  bate = false; await B.rodar({ E, solUsd: 100, pausa: 0, salvar: () => {}, log: () => {}, buscar: async (m) => T[m] }); assert.equal(E.pronto, true); const s = B.resumo(E); assert.equal(s.carteiras, 2); assert.deepEqual(s.repetem.map((x) => x.slice(0, 3)), [['A', 2, 0], ['B', 1, 1]]); console.log('Teste do estudo das baleias: ok');
}
{ // 01/01 21:45: estudo dos padrões de candle
  const X = await import('./estudo-velas.mjs'), T = 1798840020000 - 1798840020000 % 60000, q = []; for (let k = 0; k < 240; k++) { const a = 8e-6 * (1 + k / 200), b = 8e-6 * (1 + (k + 1) / 200); q.push([T + k * 15000, a, b * 1.005, a * 0.995, b, 200]); }
  const M = X.porMinuto(q); assert.equal(M.length, 60); const f = X.foto(M, 20); assert.equal(f.length, X.CAMPOS.length - 5); const F = X.fotografar(q, T + 6 * 3600000); assert.equal(F.length, 14); assert.ok(F.every((x) => x.length === X.CAMPOS.length && x.every((v) => v === null || Number.isFinite(v))));
  const g = Object.fromEntries(X.CAMPOS.map((c, k) => [c, f[k]])); assert.equal(g.idade, 20); assert.equal(g.verdes5, 5); assert.equal(g.fundosSubindo, 4); assert.equal(g.abaixoTopo, 0);
  assert.deepEqual(X.foto(M.slice(0, 21), 20), f, 'só usa o que já dava para ver'); const cai = q.map((x, k) => (k >= 84 ? [x[0], 5e-6, 5e-6, 4e-6, 4e-6, 200] : x)); assert.equal(X.depois(cai, T + 20 * 60000)[2] < 20, true); console.log('Teste do estudo de candles: ok');
}
{ // 01/01 22:00: padrões das aulas da Kerah
  const P = await import('./padroes.mjs'), X = await import('./estudo-velas.mjs'), T0 = 1798840200000, v = (L) => L.map(([a, c, vol = 500, mx = Math.max(a, c), mn = Math.min(a, c)], k) => [T0 + k * 60000, a, mx, mn, c, vol]), tem = (L, p) => { const M = v(L); return P.padroes(M, M.length - 1).has(p); };
  const lado = Array.from({ length: 24 }, (_, k) => (k % 2 ? [102, 100] : [100, 102]));
  assert.ok(tem([...lado, [102, 120, 2500]], 'rompimento')); assert.ok(tem([...lado, [102, 120, 2500]], 'caixote')); assert.ok(tem([...lado, [102, 120, 2500]], 'ignicao')); assert.ok(tem([...lado, [102, 120, 200]], 'rompeSemVolume')); assert.ok(!tem([...lado, [102, 120, 200]], 'rompimento'));
  assert.ok(tem([...lado, [102, 120, 2500], [120, 112], [112, 104], [104, 112]], 'pullback')); assert.ok(tem([...lado, [100, 101, 500, 104, 97]], 'indecisa'));
  const U = [[90, 100], ...Array.from({ length: 20 }, (_, k) => { const y = (z) => 60 + 40 * ((z - 10) / 10) ** 2; return [y(k), y(k + 1) * 0.98, k > 10 ? 900 : 400]; })]; assert.ok(tem(U, 'xicara'), 'U'); assert.ok(!tem(U.slice(0, 12), 'xicara'), 'metade do U ainda não');
  const sobe = [[100, 101], [101, 102], [102, 103], [103, 130, 3000], [130, 160, 3000], [160, 200, 3000]]; assert.ok(tem([...sobe, [200, 190, 600], [190, 185, 500], [185, 188, 400], [188, 205, 1500]], 'bandeira')); assert.ok(tem([...sobe, [200, 170], [170, 155], [155, 165]], 'fibo382a618')); assert.ok(tem([...sobe, [200, 110], [110, 60], [60, 62]], 'quaseMorta'));
  assert.ok(tem([...lado, [102, 70, 3000], [70, 78]], 'capitulacao')); assert.ok(tem([...lado, [102, 70, 800], [70, 72]], 'vermelhaGorda')); assert.ok(!tem([...lado, [102, 70, 800], [70, 95]], 'vermelhaGorda'));
  const M = v([...lado, [102, 120, 2500], [120, 90], [90, 95]]), i = 24; assert.equal(P.emBits(P.padroes(M, i)), P.emBits(P.padroes(M.slice(0, i + 1), i)), 'não olha o futuro'); const r = X.leitor(M); assert.equal(r.B5(3), 0);
  const q = M.flatMap((x) => [0, 1, 2, 3].map((k) => [x[0] + k * 15000, ...[0, 1, 2, 3].map((z) => x[z + 1] * 1e-7), x[5] / 4])); const A = X.aparicoes(q, Infinity); assert.ok(A.length > 0 && A.every((a) => a.length === 11 && a.every(Number.isFinite))); console.log('Teste dos padrões das aulas: ok');
}
{ // 01/01 21:45 (FFD): passou do topo depois de corrigir
  const W = await import('./despertar.mjs'), T = 1798840000000, M1 = 60000, par = (mc, x = {}) => ({ baseToken: { address: 'F', symbol: 'FFD' }, dexId: 'pumpfun', priceUsd: String(mc / 1e9), marketCap: mc, volume: { m5: 9000, h1: 90000 }, txns: { m5: { buys: 150, sells: 90 } }, priceChange: { m5: 20, h1: 100 }, ...x });
  const E = {}, av = []; let mc = 26000; const d = { log() {}, espera: async () => {}, avisar: async (a) => { av.push(a); }, pares: async () => [par(mc)] }, L = [['F', 'FFD', T - 5 * M1, 'aguardando', 0, 0]];
  await W.volta(E, L, d, T); mc = 3000; await W.volta(E, L, d, T + 8 * M1); mc = 25000; await W.volta(E, L, d, T + 20 * M1); assert.equal(E.ev.length, 0, 'ainda não passou'); mc = 28000; await W.volta(E, L, d, T + 24 * M1);
  assert.equal(E.ev.length, 1); assert.equal(E.ev[0].k, 'rompeu'); assert.equal(E.ev[0].s, 'FFD'); assert.equal(av.length, 1); assert.equal(av[0].titulo, '🚀 FFD passou do topo'); assert.match(av[0].texto, /de US\$ 26 mil até US\$ 3,0 mil e agora vale US\$ 28 mil\. 150 compras e 90 vendas/);
  const E2 = {}; mc = 26000; const LE = [['F', 'FFD', T, 'barrada', 0, 1]]; await W.volta(E2, LE, d, T); mc = 3000; await W.volta(E2, LE, d, T + 8 * M1); mc = 28000; await W.volta(E2, LE, d, T + 24 * M1); assert.equal(E2.ev[0].env, 1); assert.equal(av.length, 1, '02/01 06:50: escondida não avisa'); assert.deepEqual(E2.pedidas, []);
  assert.deepEqual(W.escondidas([{ mint: 'a', at: T, motivo: 'Envolvido em moeda que nasceu e morreu entre os donos (x, 2%)' }, { mint: 'b', at: T, motivo: 'Envolvido em moeda que' }, { mint: 'b', at: T, motivo: 'Dev na lista negra' }], T).map((x) => x[0]), ['a']);
  const K = await import('./copia-kerah.mjs'); assert.equal(K.valor({ usd: 1 }, {}), 1); assert.equal(K.valor({ usd: 1 }, { usd: 5 }), 5); assert.equal(K.valor({ usd: 1 }, { usd: 7 }), 1); assert.throws(() => K.salvarValor(50)); console.log('Teste do topo rompido e do valor da 💎: ok');
}
{ // 01/01 22:10: selo das baleias no Ranking, alerta de envolvido e compra que segue barrada
  const K = await import('./ranking.mjs'), T = 1798840000000, H = 3600000, E = {}, b = [{ g: 'baleias', mint: 'B', sym: 'BAL', at: T - H, quem: [{ w: 'w1' }] }, { g: 'baleias', mint: 'B', sym: 'BAL', at: T - 2 * H, quem: [{ w: 'w2' }] }, { g: 'baleias', mint: 'V', sym: 'V', at: T - 30 * H, quem: [{ w: 'w1' }] }];
  K.juntar(E, { baleias: b }, T); assert.deepEqual(Object.keys(E.m), ['B']); Object.assign(E.m.B, { u: T, p: 1, mc: 20000, g: [1, 1, 0, 0], v: [2000, 3000, 0, 0], b: [60, 90, 0, 0], x: [20, 40, 0, 0], e: [1, 1] }); const o = K.montar(E, T); assert.equal(o.moedas[0].bl, 2); assert.ok(o.moedas[0].o.includes('b')); K.juntar(E, {}, T + H); assert.equal(E.m.B.bl, undefined);
  const fs = await import('node:fs'), os = await import('node:os'), pt = await import('node:path'), dir = fs.mkdtempSync(pt.join(os.tmpdir(), 'env')), ant = process.env.FARO_PUSH_DIR, ME = 'AlertaMint11111111111111111111111111111111111'; process.env.FARO_PUSH_DIR = dir;
  try { const BL = await import('./bloqueio.mjs'), AF = await import('./analise-fonte.mjs'); fs.writeFileSync(pt.join(dir, 'devs-bloqueados-log.json'), JSON.stringify({ moedas: [{ mint: 'velhaEnv', motivo: 'Envolvido em moeda que nasceu e morreu entre os donos (x, 2%)' }, { mint: 'dev', motivo: 'Dev na lista negra' }] }));
    assert.equal(await BL.registrarEnvolvido({ mint: ME, symbol: 'X', motivo: 'Envolvido em moeda que nasceu e morreu entre os donos (x, 2.2%)' }, () => {}), true); assert.equal(await BL.registrarEnvolvido({ mint: ME, motivo: 'x' }, () => {}), false); assert.deepEqual([...AF.barradas(true)], ['dev']); assert.deepEqual([...AF.barradas()].sort(), [ME, 'dev', 'velhaEnv'].sort()); assert.ok(AF.envolvidas().has(ME));
    const c = { mint: ME, creator: 'DevOk1111111111111111111111111111111111111111', funil: 't', log: () => {}, resolver: false }; assert.equal((await BL.checarMoeda(c)).estado, 'bloqueada', '02/01 06:50: some do Faro'); const r = await BL.checarMoeda({ ...c, compra: true }); assert.equal(r.estado, 'bloqueada'); assert.match(r.motivo, /^Envolvido/); assert.equal((await BL.checarMoeda({ ...c, mint: 'velhaEnv', compra: true })).estado, 'bloqueada'); assert.match((await import('./jeito.mjs')).julgarDev(r, null, {}).nunca, /Envolvido/);
  } finally { if (ant === undefined) delete process.env.FARO_PUSH_DIR; else process.env.FARO_PUSH_DIR = ant; } console.log('Teste do alerta de envolvido e das baleias: ok');
}
{ // 01/01 23:35: padrões junto com a entrada do perfil
  const X = await import('./estudo-velas.mjs'), T = 1798840020000 - 1798840020000 % 60000, V = [[2, 9], [9, 12], [12, 8.5], [8.5, 8], [8, 9.5], [9.5, 13], [13, 15], [15, 16]], q = V.flatMap(([a, c], k) => [0, 1, 2, 3].map((z) => { const p = (y) => (a + (c - a) * y / 4) * 1e-6; return [T + k * 60000 + z * 15000, p(z), Math.max(p(z), p(z + 1)), Math.min(p(z), p(z + 1)), p(z + 1), 2000]; }));
  const e = X.entradas(q, T + 6 * 3600000); assert.ok(e.length >= 1, 'a entrada da regra aparece'); assert.ok(e.every((x) => x.length === 7 && x.every((y) => y === null || Number.isFinite(y)))); assert.equal(e[0][0], 5, 'compra durante a 2ª verde'); console.log('Teste das entradas com padrões: ok');
}
{ // 02/01 00:21: depois de uma recusa, continua de onde parou e não deixa as do fim sem leitura
  const V = await import('./vigias.mjs'), T = 1798850000000, lidas = new Set(); let cota = 0; const g = { id: 'y', nome: 'Y', avisar: false, regra: 'primeira', cadaSeg: 60, carteiras: Array.from({ length: 12 }, (_, i) => ({ endereco: `c${i}`, nome: `c${i}` })) }, E = { pausa: 0 };
  for (let v = 0; v < 4; v++) { cota = 4; await V.volta({ grupos: [g] }, E, { agora: T + v * 130000, chamar: async (_, p) => { if (cota-- <= 0) throw new Error('429'); lidas.add(p[0]); return []; }, avisar: async () => {}, precos: async () => ({}), checar: async () => ({ estado: 'ok' }) }); }
  assert.equal(lidas.size, 12); console.log('Teste da vigia que continua de onde parou: ok');
}
{ // 01/01 23:58: o RPC recusando (429) não é martelado, e a moeda em Segurar conta como vista
  const V = await import('./vigias.mjs'), T = 1798850000000; let n = 0; const g = { id: 'x', nome: 'X', avisar: false, regra: 'primeira', cadaSeg: 60, carteiras: Array.from({ length: 13 }, (_, i) => ({ endereco: `w${i}`, nome: `w${i}` })) }, E = { pausa: 0 }, op = (t) => ({ agora: t, chamar: async () => { n++; throw new Error('429'); }, precos: async () => ({}), avisar: async () => {}, checar: async () => ({ estado: 'ok' }) });
  await V.volta({ grupos: [g] }, E, op(T)); const n1 = n; assert.ok(n1 <= 6, 'para depois de 3 recusas'); assert.equal(E.saude.x.ok, 0); await V.volta({ grupos: [g] }, E, op(T + 70000)); assert.equal(n, n1, 'descansa 2 min'); await V.volta({ grupos: [g] }, E, op(T + 125000)); assert.ok(n > n1);
  assert.match((await import('node:fs')).readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'), /for \(const t of sg\) if \(px\[t\.mint\] > 0\) viPreco\(t\.mint\)/); console.log('Teste do descanso do RPC e do Segurar visto: ok');
}
{ // 01/01 23:56: mais de 3 compras na moeda que está no lucro
  const Q = await import('./jeito.mjs'), c = Q.P, k = (...r) => ({ compras: r.map((x) => ({ ok: true, mint: 'A', usd: 5, r: x })) });
  assert.equal(Q.podeDeNovo(k(-18, -18), 'A', c), true); assert.equal(Q.podeDeNovo(k(-18, -18, 10), 'A', c), false); assert.equal(Q.podeDeNovo(k(80, -18, -18), 'A', c), true); assert.equal(Q.podeDeNovo(k(80, -18, -18, -18, -18, -18), 'A', c), false, 'devolveu o lucro: para');
  assert.equal(Q.podeDeNovo(k(null, null, null), 'A', c), false, 'vendidas por ela não contam'); assert.equal(Q.podeDeNovo(k(5, 5, 5), 'B', c), true); console.log('Teste da 4ª compra no lucro: ok');
}
{ // 02/01 00:05 (This is fine): não compra moeda com o mesmo nome de uma que ela tem
  const C = await import('./copia.mjs'), L = [{ id: 'A', symbol: 'FINE', name: 'This is fine', usdPrice: 1 }, { id: 'B', symbol: 'FINE', name: 'This is Fine!', usdPrice: 1e-5 }, { id: 'D', symbol: 'AFK', name: 'AFK Studios', usdPrice: 1 }];
  assert.equal(C.mesmoNome('A', L, { B: 200000, D: 1 }), 'FINE'); assert.equal(C.mesmoNome('A', L, { B: 100 }), null, 'resto de centavos não conta'); assert.equal(C.mesmoNome('A', L, { D: 1 }), null); assert.equal(C.mesmoNome('D', L, { A: 1, B: 1e6 }), null); console.log('Teste do mesmo nome na carteira: ok');
}
{ // 02/01 08:09 e 08:15: aviso depois de 20 compras de US$ 3 e venda em partes (SliTaz)
  const Q = await import('./jeito.mjs'), mk = (n, r, o = {}) => Array.from({ length: n }, (_, k) => ({ mint: `${o.m || 'm'}${k}`, symbol: `${o.m || 'm'}${k}`, ok: true, usd: 3, r, fim: 2, at: 1, ...o.x }));
  const fora = [...mk(5, 50, { m: 'um', x: { usd: 1, volta: true } }), ...mk(30, 50, { m: 'dois', x: { usd: 2 } }), ...mk(3, undefined, { m: 'dela' }), ...mk(1, 90, { m: 'teste', x: { teste: ['a'] } })];
  let v = Q.avaliarValor({ compras: [...fora, ...mk(19, 10)] }); assert.deepEqual([v.n, v.pronto, v.ideia, v.dela], [19, false, null, 3], 'só conta as normais de US$ 3 com resultado');
  v = Q.avaliarValor({ compras: [...fora, ...mk(20, 10)] }); assert.deepEqual([v.n, v.ideia, v.media, v.usd], [20, 'sobe', 10, 6]); assert.match(Q.textoAval(v).titulo, /US\$ 5/); assert.match(Q.textoAval(v).texto, /3 vendidas por você ficaram fora/);
  v = Q.avaliarValor({ compras: [...mk(1, 300, { m: 'sorte' }), ...mk(19, -5)] }); assert.deepEqual([v.ideia, v.melhor, v.sem], ['fica', 'sorte0', -5], 'uma sorte só não basta'); assert.match(Q.textoAval(v).titulo, /melhor ficar/);
  v = Q.avaliarValor({ compras: mk(25, -5) }); assert.deepEqual([v.n, v.ideia], [20, 'desce']); assert.match(Q.textoAval(v).texto, /voltar para US\$ 2/);
  const avisos = [], E = { compras: mk(20, 10), valor: 3 }, t0 = Date.now(), d = { log: () => {}, avisar: async (x) => { avisos.push(x.titulo); }, perfil: async () => ({ name: 'jeito', compra: true, at: t0 }), carteira: async () => [], solUsd: async () => 58, saldo: async () => 1, vigia: async () => ({}), infos: async () => ({}), precos: async () => ({}), candidatas: async () => new Map() }, c = { ...Q.P, usd: 3, usdAlto: 0, escolhido: 3, teste: null };
  await Q.volta(E, d, c, t0); await Q.volta(E, d, c, t0 + 1000); assert.equal(avisos.filter((x) => /20 compras de US\$ 3/.test(x)).length, 1, 'avisa uma vez só'); assert.equal(c.usd, 3, 'não muda o valor');
  const vende = (o) => { const E2 = { provado: 1, compras: [{ mint: 'S', symbol: 'S', ok: true, usd: 2, sol: 0.0348, at: t0, vista: true, sumiu: 1, ...o }] }; return Q.conferirAbertas(E2, new Set(), { sold: { S: { ok: true, at: t0 + 1, outSol: 0.0361, why: 'x' } }, partial: o.partial || [] }, t0 + 200000)[0]; };
  assert.equal(vende({ q0: 100, q1: 50 }).r, 107.5, 'metade saiu antes: compara com metade da compra'); assert.equal(vende({ q0: 100, q1: 100 }).r, 3.7); assert.equal(vende({}).r, 3.7, 'sem leitura: como antes'); assert.equal(vende({ q0: 100, q1: 50, partial: [{ mint: 'S', at: t0 + 1, outSol: 0.0361 }] }).r, 107.5, 'metade vendida pelo robô: soma as duas, como antes');
  const S = { compras: [{ mint: Q.SLITAZ.mint, at: Q.SLITAZ.at, r: 3.7, sol: 0.0348, solSaida: 0.03609 }] }; assert.deepEqual([Q.corrigirSlitaz(S), S.compras[0].r, Q.corrigirSlitaz(S), S.compras[0].r], [true, 107.4, false, 107.4], 'corrige uma vez só'); console.log('Teste do aviso das 20 compras e da venda em partes: ok');
}
{ // 02/01 08:11 (IPO Pad): dono que já participou de golpe, conferido pela vigia em segundos
  const G = await import('./golpista.mjs'), env = new Set(['Bvgac6xxxx']), outros = Array.from({ length: 30 }, (_, k) => ({ owner: `o${k}`, pct: 0.5 })), com = (p) => [...outros, ...(p ? [{ owner: 'Bvgac6xxxx', pct: p }] : [])], novo = () => ({ op: 1000, lido: 0 });
  let M = novo(); assert.equal(G.lerDonos(M, com(0), env, 1), false); assert.equal(M.at, undefined); assert.equal(G.motivo(M, 1), null, 'sem golpista não vende'); assert.equal(G.lerDonos(M, com(0.9), env, 2), false, 'menos de 1% não conta');
  assert.equal(G.lerDonos(M, com(2.4), env, 3), true, 'achou'); assert.equal(G.lerDonos(M, com(3.2), env, 4), false, 'avisa uma vez'); const a = G.aviso({ symbol: 'IPO', mint: 'x' }, M, true); assert.match(a.texto, /3,2%/); assert.match(a.texto, /vende tudo/); assert.match(G.aviso({ symbol: 'IPO' }, M, false).texto, /não vai vender/);
  assert.equal(G.motivo(M, 100, G.G, 0), null, 'guarda o preço do aviso'); assert.equal(G.motivo(M, 96, G.G, 1000), null, '-4%: espera'); assert.equal(G.motivo(M, 94, G.G, 2000), null, 'primeira leitura da queda'); assert.equal(G.motivo(M, 97, G.G, 3000), null, 'voltou: zera'); assert.equal(G.motivo(M, 94, G.G, 4000), null); assert.match(G.motivo(M, 93, G.G, 6000), /caiu 7% depois do aviso/);
  M = novo(); G.lerDonos(M, com(3.2), env, 1); G.motivo(M, 100); G.lerDonos(M, outros.slice(0, 5), env, 2); assert.equal(M.quem.Bvgac6xxxx.baixa, 0, 'leitura pela metade não vale'); G.lerDonos(M, com(0), env, 3); assert.equal(G.motivo(M, 100), null, 'confere de novo antes'); assert.equal(G.espera(M, 1000, 1e7), G.G.conferir); G.lerDonos(M, com(0), env, 4); assert.match(G.motivo(M, 100), /vendeu 100% do que tinha/); assert.match(G.motivo(M, undefined), /vendeu 100%/, 'sem preço, a venda da carteira ainda vale');
  M = novo(); G.lerDonos(M, com(3.2), env, 1); G.lerDonos(M, com(1), env, 2); G.lerDonos(M, com(3.2), env, 3); assert.equal(G.motivo(M, 1), null); assert.equal(M.quem.Bvgac6xxxx.baixa, 0, 'voltou: era leitura errada');
  // o pedaço da vigia de verdade, com a linha do tempo da IPO Pad
  const fs = await import('node:fs'), w = fs.readFileSync(new URL('./watch.mjs', import.meta.url), 'utf8'), i = w.indexOf('const gpLendo'), f = w.indexOf('const marcarTodas'), cod = w.slice(i, f).replace("await import('./bloqueio.mjs')", 'BL'); assert.ok(i > 0 && f > i);
  const cena = async ({ modo = null, entrada = 1, precos, donos }) => { const vendas = [], avisos = [], held = [{ mint: 'I', symbol: 'IPO', position: { avgPriceUsd: entrada, lastBuyAt: 5 }, heldAmount: 10 }], mem = {}, ESC = modo ? { I: { alvoPct: modo } } : {}; let k = 0, agora = 1e6; const D = { now: () => agora };
    const fn = new Function('GP', 'cfg', 'ESC_PAINEL', 'MANUAL', 'liveEntry', 'mem', 'held', 'done', 'compradaEm', 'donosPelaJupiter', 'BL', 'log', 'avisar', 'precosJup', 'sell', 'Date', `${cod}; return venderGolpistas;`)(G, {}, ESC, 1000, {}, mem, held, () => vendas.length > 0, () => 5, async () => ({ topHolders: com(donos[Math.min(k, donos.length - 1)]), knownAccounts: {} }), { lerBloqueio: async () => ({ envolvidos: env }), envolvidoEntre: () => 'm', registrarEnvolvido: async () => true }, () => {}, async (x) => { avisos.push(x); }, async () => ({ I: precos[Math.min(k, precos.length - 1)] }), async (t, m) => { vendas.push(m); }, D);
    for (; k < 8; k++) { await fn(); await new Promise((r) => setTimeout(r, 2)); agora += 15000; } return { vendas, avisos: avisos.length }; };
  let r = await cena({ precos: [1], donos: [0, 2.4, 3.2, 0] }); assert.equal(r.avisos, 1); assert.match(r.vendas[0], /vendeu 100%/); r = await cena({ precos: [1, 1, 1, 0.9], donos: [0, 2.4] }); assert.match(r.vendas[0], /caiu 10%/); r = await cena({ precos: [1], donos: [3] }); assert.deepEqual([r.vendas.length, r.avisos], [0, 1], 'não caiu e ela não vendeu: só avisa');
  r = await cena({ modo: 1000, precos: [1, 1, 0.5], donos: [3, 0] }); assert.deepEqual([r.vendas.length, r.avisos], [0, 1], 'Só manual: avisa e não vende'); r = await cena({ entrada: 0, precos: [1, 0.5], donos: [3, 0] }); assert.equal(r.vendas.length, 0, 'recebida sem pagar: não vende'); console.log('Teste do dono de golpe visto pela vigia: ok');
}
{ // 02/01 08:27: simulação em silêncio das barradas só por dono de golpe antigo
  const Q = await import('./jeito.mjs'), BR = await import('./barradas.mjs'), T = Math.floor(Date.now() / 60000) * 60000 + 30000, ENV = 'lista negra: Envolvido em moeda que nasceu e morreu entre os donos (Bvgac6..., 3.0%)';
  const B = {}, E = { fora: { A: { at: T, por: ENV }, Z: { at: T, por: 'moeda velha' } }, nota: { H: { at: T, nota: 80, env: true }, K: { at: T, nota: 80 } }, arm: { H: { min: Math.floor(T / 60000), feito: true, ok: 2, topo1: 1, x: { i: { symbol: 'H' } } }, K: { min: Math.floor(T / 60000) } }, dev: { H: { ok: true, at: T } }, copia: { H: { ok: true, at: T } }, compras: [{ mint: 'R1', symbol: 'R1', at: T + 1, px: 1, usd: 3, ok: true }, { mint: 'R2', symbol: 'R2', at: T + 1, px: 1, usd: 1, ok: true, volta: true }, { mint: 'R0', symbol: 'R0', at: T - 9, px: 1, usd: 3, ok: true }] }, antes = JSON.stringify(E);
  BR.juntar(B, E, Q.soEnvolvido, T); BR.juntar(B, E, Q.soEnvolvido, T + 5); assert.deepEqual(Object.keys(B.env).sort(), ['A', 'H'], 'só as barradas por dono de golpe'); assert.deepEqual(B.livres.map((x) => x.mint), ['R1'], 'só as compras normais depois de ligar'); assert.deepEqual([B.arm.H.feito, B.arm.H.ok, B.nota.H.env, B.dev.H.ok, B.arm.K], [false, 0, false, true, undefined], 'armada passa na mesma vela'); assert.equal(JSON.stringify(E), antes, 'não mexe no robô de verdade');
  const chamou = [], logs = []; const d = { ultC: new Map([['A', { de: 'seguida' }], ['Z', { de: 'nova' }]]), candidatas: async () => { throw new Error('não chama'); }, dev: async (...a) => { chamou.push(a); return { ok: true }; }, nota: async () => ({ nota: 90, env: true }), comprar: async () => { throw new Error('NUNCA'); }, segurar: async () => { throw new Error('NUNCA'); }, salvar: () => { throw new Error('NUNCA'); }, avisar: async () => { throw new Error('NUNCA'); }, precos: async () => ({ R1: 0.8, S: 1.5 }) }, b = BR.ligacoes(B, d, (s) => logs.push(s));
  assert.deepEqual([...(await b.candidatas(T)).keys()], ['A']); await b.dev('A', {}, true); assert.deepEqual(chamou[0].slice(2), [true, false, true], 'pede a leitura do dev sem barrar'); assert.equal((await b.nota('A', {})).env, false); assert.deepEqual(await b.comprar('A', 1), { sig: null }); b.salvar({}); await b.avisar({}); assert.equal(b.segurar, undefined); b.log('A: nota'); b.log('COMPROU A por US$ 3'); assert.equal(logs.length, 1);
  B.compras.push({ mint: 'S', symbol: 'S', at: T, px: 1, usd: 3, ok: true }); await BR.seguir(B, d, () => {}, T + 60000); assert.equal(B.livres[0].r, -23.5); assert.equal(B.compras[0].r, undefined); assert.equal(B.compras[0].linha > 1, true); const p = BR.placar(B); assert.deepEqual([p.barradas.n, p.barradas.abertas, p.livres.n, p.livres.media, p.livres.usd], [0, 1, 1, -23.5, -0.7]);
  assert.equal(BR.aviso(B), null); B.compras = Array.from({ length: 20 }, (_, k) => ({ mint: `q${k}`, ok: true, fim: 1, r: k ? 2 : 100 })); const a = BR.aviso(B); assert.match(a.texto, /20 de 20 no lucro/); assert.equal(BR.aviso(B), null, 'uma vez só'); assert.equal(BR.placar(B).barradas.semMelhor, 2);
  // uma compra de faz de conta do começo ao fim, com as funções de verdade do perfil
  const min = Math.floor(T / 60000), B2 = { desde: T, env: { H: T }, compras: [], livres: [], on: true, estado: 'ok', provado: 1, fora: {}, dev: { H: { ok: true, at: T } }, nota: { H: { at: T, nota: 80, env: false } }, copia: { H: { ok: true, at: T } }, caixa: { solUsd: 58, saldo: 100 }, arm: { H: { min, topo1: 1, nasc: 0.5, queda: 30, med: 1, x: { i: { symbol: 'H' }, vez: 0, de: 'seguida' } } } }, d2 = { ...d, copia: async () => null, agora: async () => ({ px: 1.06, mcap: 9000, nC: 20, nV: 5, entrou: 900, saiu: 100, dec: 6 }), velas: async () => [[min * 60000, 1, 1.07, 1, 1.06, 99999]], doGrupo: async () => new Map() }, b2 = BR.ligacoes(B2, d2, () => {}), c = { ...Q.P, usd: 3, usdAlto: 0, escolhido: null, teste: null };
  await Q.gatilho(B2, b2, c, T); await Q.gatilho(B2, b2, c, T + 3000); assert.deepEqual([B2.compras.length, B2.compras[0]?.usd, B2.compras[0]?.ok], [1, 3, true], 'compra de faz de conta de US$ 3'); console.log('Teste da simulação das barradas por dono de golpe: ok');
}
