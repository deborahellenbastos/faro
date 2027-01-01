// Análise de uma moeda: os 6 pontos do checklist + alertas do RugCheck + força de compra.
// Funções puras (sem internet), para poderem ser testadas com dados simulados.

import { anotar as anotarDespejo } from './despejo.mjs';
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const fmtPct = (v) => `${num(v).toFixed(1)}%`;
const fmtUsd = (v) => {
  const n = num(v);
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
};

// Escolhe o par com mais liquidez de uma moeda no DexScreener e resume os dados de mercado
export function summarizeMarket(pairs, now = Date.now()) {
  if (!Array.isArray(pairs) || pairs.length === 0) return null;
  // Prefere pares contra SOL/USDC/USDT (onde a negociação acontece de verdade). Pares contra tokens exóticos
  // (ex.: ações tokenizadas) podem ter liquidez alta no papel, mas quase sem negociação nem gráfico
  const MAIN = new Set(['SOL', 'WSOL', 'USDC', 'USDT']);
  // 30/11 (PUMPCAT): agora há moedas negociadas contra o PUMP. O par de verdade era PUMPCAT/PUMP com US$ 13 mil e havia um
  // par contra SOL na Meteora com US$ 2: o robô usava o de US$ 2 ("liquidez sumiu", preço errado). O par contra SOL/USDC
  // só tem preferência quando tem pelo menos um quarto da liquidez do maior
  const byLiq = (a, b) => num(b?.liquidity?.usd) - num(a?.liquidity?.usd);
  const top = [...pairs].sort(byLiq)[0];
  const main = pairs.filter((p) => MAIN.has(String(p?.quoteToken?.symbol || '').toUpperCase()) && num(p?.liquidity?.usd) >= num(top?.liquidity?.usd) * 0.25);
  const best = [...(main.length ? main : pairs)].sort(byLiq)[0];
  const created = num(best.pairCreatedAt, 0);
  const buysH1 = num(best?.txns?.h1?.buys);
  const sellsH1 = num(best?.txns?.h1?.sells);
  return {
    symbol: best?.baseToken?.symbol || '?',
    name: best?.baseToken?.name || '',
    priceUsd: num(best.priceUsd),
    liquidityUsd: num(best?.liquidity?.usd),
    // 29/11: na curva da pump.fun (e na curva da Meteora) o DexScreener não informa liquidez: não é $0 de verdade
    naCurva: ['pumpfun', 'meteoradbc'].includes(best?.dexId) && best?.liquidity?.usd == null,
    mcapUsd: num(best.marketCap, num(best.fdv)),
    pairCreatedAt: created || null,
    ageMin: created ? Math.max(0, (now - created) / 60000) : null,
    volumeH1: num(best?.volume?.h1),
    volumeH24: num(best?.volume?.h24),
    buysH1,
    sellsH1,
    buyRatioH1: buysH1 + sellsH1 > 0 ? (buysH1 / (buysH1 + sellsH1)) * 100 : 0,
    priceChangeH1: num(best?.priceChange?.h1),
    priceChangeH24: num(best?.priceChange?.h24),
    quoteSymbol: best?.quoteToken?.symbol || 'SOL',
    boosts: num(best?.boosts?.active),
    priceNative: num(best.priceNative),
    fdvUsd: num(best.fdv),
    periods: Object.fromEntries(['m5', 'h1', 'h6', 'h24'].map((k) => [k, {
      chg: num(best?.priceChange?.[k]),
      buys: num(best?.txns?.[k]?.buys),
      sells: num(best?.txns?.[k]?.sells),
      vol: num(best?.volume?.[k]),
    }])),
    pairUrl: best.url || null,
    pairAddress: best.pairAddress || null,
    dexId: best.dexId || null,
    icon: best?.info?.imageUrl || null,
    socials: [...(best?.info?.websites || []), ...(best?.info?.socials || [])]
      .map((s) => ({ label: s.label || s.type || 'link', url: s.url }))
      .filter((s) => s.url)
      .slice(0, 6), // 04/12: até 6 (site, X, Telegram, Discord e mais um ou dois), para contar as redes
  };
}

// Filtro rápido só com dados de mercado (antes de gastar uma consulta no RugCheck).
// Retorna lista de motivos. Todos são "temporários": podem mudar nas próximas rodadas.
export function prefilter(m, cfg) {
  const f = cfg.filtros;
  const b = cfg.busca;
  const reasons = [];
  if (m.ageMin == null) reasons.push('Sem data de criação do par');
  else if (m.ageMin < b.idadeMinimaMinutos) reasons.push(`Muito nova (${m.ageMin.toFixed(0)} min), aguardando ${b.idadeMinimaMinutos} min`);
  // 17/11: com par de até 15 min e liquidez abaixo de US$ 20 mil, 10 de 12 aprovadas viraram rug. Pouca liquidez espera mais.
  else if (b.idadePoucaLiquidezMin && !m.naCurva && m.liquidityUsd < (b.poucaLiquidezUsd ?? 20000) && m.ageMin < b.idadePoucaLiquidezMin)
    reasons.push(`Nova e com pouca liquidez (${m.ageMin.toFixed(0)} min, ${fmtUsd(m.liquidityUsd)}): aguardando ${b.idadePoucaLiquidezMin} min`);
  if (m.naCurva) reasons.push('Na curva da pump.fun: sem liquidez para medir ainda');
  else if (m.liquidityUsd < f.liquidezMinimaUsd) reasons.push(m.liquidityUsd > 0 ? `Liquidez baixa (${fmtUsd(m.liquidityUsd)})` : 'Liquidez zerada ($0)');
  if (m.mcapUsd < f.marketCapMinimoUsd) reasons.push(`Market cap baixo (${fmtUsd(m.mcapUsd)})`);
  if (m.mcapUsd > f.marketCapMaximoUsd) reasons.push(`Market cap acima do limite (${fmtUsd(m.mcapUsd)})`);
  if (m.volumeH1 < f.volumeH1MinUsd) reasons.push(`Pouco volume na última hora (${fmtUsd(m.volumeH1)})`);
  if (m.buyRatioH1 < f.comprasSobreTotalH1MinPct) reasons.push(`Mais vendas que compras na última hora (${fmtPct(m.buyRatioH1)} compras)`);
  return reasons;
}

// 18/12 (Kerah, caso Donut): para moeda muito nova o RugCheck RESPONDE, mas com o relatório oco: creator nulo, nenhuma pool
// (markets vazio), nenhum dono (topHolders vazio) e totalHolders 0, com a moeda negociando forte. Não é "seguro" nem
// "perigo": é falta de dado. Esse relatório não vira referência, nota, lista negra nem insiders, e não aprova nem reprova
export function rugVazio(r) {
  if (!r || typeof r !== 'object' || r._proprio) return false;
  const vazio = (x) => !Array.isArray(x) || x.length === 0;
  return !r.creator && vazio(r.markets) && vazio(r.topHolders) && !(Number(r.totalHolders) > 0) && vazio(r.creatorTokens);
}
export const RUG_VAZIO_MSG = 'RugCheck ainda sem dados desta moeda (relatório vazio)';

// Extrai do relatório do RugCheck o que importa, de forma defensiva (campos podem faltar)
export function summarizeRug(r) {
  if (!r || typeof r !== 'object') return null;
  const known = r.knownAccounts || {};
  const markets = Array.isArray(r.markets) ? r.markets : [];

  // Contas que são pools / travas de liquidez: não contam como "holder"
  const excluded = new Set();
  for (const mk of markets) {
    for (const k of ['pubkey', 'liquidityAAccount', 'liquidityBAccount', 'liquidityA', 'liquidityB']) {
      if (typeof mk?.[k] === 'string') excluded.add(mk[k]);
    }
  }
  for (const [addr, info] of Object.entries(known)) {
    const t = String(info?.type || '').toUpperCase();
    if (t === 'AMM' || t === 'LOCKER') excluded.add(addr);
  }

  let creator = r.creator || null;
  if (!creator) {
    const c = Object.entries(known).find(([, i]) => String(i?.type || '').toUpperCase() === 'CREATOR');
    if (c) creator = c[0];
  }

  const holders = (Array.isArray(r.topHolders) ? r.topHolders : [])
    .filter((h) => !excluded.has(h?.address) && !excluded.has(h?.owner))
    .map((h) => ({ address: h.address, owner: h.owner, pct: num(h.pct), ui: num(h.uiAmount), insider: !!h.insider }))
    .sort((a, b) => b.pct - a.pct);

  // 18/12: sem nenhum dono no relatório o top 10 é DESCONHECIDO (null), não 0% (dava nota cheia de distribuição)
  const semDonos = holders.length === 0;
  const top10Pct = semDonos ? null : holders.slice(0, 10).reduce((s, h) => s + h.pct, 0);
  // Bundle: muitas carteiras com fatias quase iguais (o dev compra no lançamento espalhado em várias carteiras
  // pequenas para não aparecer no top 10, e depois vende todas juntas). Maior grupo com fatias a até 1,3x uma da outra.
  // Só fatias de 0,8%+ contam: bundle costuma vir em pedaços de 1% a 3%; várias carteiras pequenas (0,5% a 0,7%)
  // com tamanhos parecidos são normais na cauda dos holders (caso ROCCO, 16/11)
  const sizes = holders.slice(0, 25).map((h) => h.pct).filter((p) => p >= 0.8).sort((a, b) => a - b);
  let twinCount = 0, twinPct = 0;
  for (let i = 0, j = 0; j < sizes.length; j++) {
    while (sizes[j] > sizes[i] * 1.3) i++;
    const n = j - i + 1, sum = sizes.slice(i, j + 1).reduce((a, v) => a + v, 0);
    if (n > twinCount || (n === twinCount && sum > twinPct)) { twinCount = n; twinPct = sum; }
  }
  // 30/11 (caso USOF): carteiras clonadas. 17 dos 20 maiores donos com EXATAMENTE o mesmo saldo (509.452 moedas cada) e
  // 1.559 holders: a oferta foi picada em centenas de carteiras iguais para parecer espalhada. Gente de verdade nunca
  // termina com o mesmo saldo até a última moeda
  const cloneMap = new Map();
  for (const h of holders.slice(0, 25)) if (h.ui > 0) { const k = h.ui.toFixed(0); cloneMap.set(k, (cloneMap.get(k) || 0) + 1); }
  const clones = Math.max(0, ...cloneMap.values());
  // 30/11 (caso ELBOCA): oferta picada em fatias PEQUENAS e quase iguais. 19 dos 20 maiores donos entre 0,62% e 0,72%
  // (ninguém maior que isso). O "bundle" acima só olha fatias de 0,8%+. Distribuição de verdade tem alguns maiores e uma
  // cauda que vai caindo; 15+ carteiras na mesma faixa (até 1,25x uma da outra) é compra combinada espalhada
  const fatias = holders.slice(0, 20).map((h) => h.pct).filter((p) => p >= 0.2).sort((a, b) => a - b);
  let gemeas = 0, gemeasPct = 0;
  for (let i = 0, j = 0; j < fatias.length; j++) {
    while (fatias[j] > fatias[i] * 1.25) i++;
    if (j - i + 1 > gemeas) { gemeas = j - i + 1; gemeasPct = fatias.slice(i, j + 1).reduce((a, v) => a + v, 0); }
  }
  const maxHolderPct = holders.length ? holders[0].pct : null;
  // 18/12: na checagem própria a fatia do dev vem lida direto (Jupiter ou saldo na blockchain), não só do top 20
  const devPct = r._proprio && Number.isFinite(r._devPct) ? r._devPct
    : creator ? holders.filter((h) => h.owner === creator || h.address === creator).reduce((s, h) => s + h.pct, 0) : null;
  const insiderHolders = holders.filter((h) => h.insider).length;
  // 15/12 (Kerah): quanto os insiders seguram e quem são (fatia de cada um), para a análise de insiders
  const insiderDonos = holders.filter((h) => h.insider && h.owner && h.owner !== creator).map((h) => ({ owner: h.owner, pct: h.pct }));

  const lpPcts = markets.map((mk) => num(mk?.lp?.lpLockedPct, NaN)).filter(Number.isFinite);
  const lpLockedPct = lpPcts.length ? Math.max(...lpPcts) : Number.isFinite(Number(r.lpLockedPct)) ? Number(r.lpLockedPct) : null;

  const risks = (Array.isArray(r.risks) ? r.risks : []).map((x) => ({
    name: x.name,
    level: x.level,
    value: x.value || '',
    description: x.description || '',
  }));

  const vazio = rugVazio(r);
  // 18/12: campo de mint/freeze AUSENTE no relatório é desconhecido (antes contava como revogado). null presente = revogado
  const mintConhecida = r.mintAuthority !== undefined || r.token?.mintAuthority !== undefined;
  const freezeConhecida = r.freezeAuthority !== undefined || r.token?.freezeAuthority !== undefined;
  return {
    vazio, mintConhecida, freezeConhecida,
    mintAuthority: r.mintAuthority ?? r.token?.mintAuthority ?? null,
    freezeAuthority: r.freezeAuthority ?? r.token?.freezeAuthority ?? null,
    lpLockedPct,
    top10Pct,
    maxHolderPct,
    insiders: Math.max(num(r.graphInsidersDetected), insiderHolders),
    insidersPct: +insiderDonos.reduce((a, h) => a + h.pct, 0).toFixed(2), insiderDonos,
    twinCount, twinPct, clones, gemeas, gemeasPct,
    creator,
    devPct,
    holders: holders.slice(0, 25).map((h) => ({ owner: h.owner, pct: h.pct, ui: h.ui })), // 30/11: para a lista negra
    devPreviousTokens: Array.isArray(r.creatorTokens) ? r.creatorTokens.length : null,
    devPrevMaxMc: (() => { const v = (Array.isArray(r.creatorTokens) ? r.creatorTokens : []).map((c) => Number(c?.marketCap)).filter(Number.isFinite); return v.length ? Math.max(...v) : null; })(),
    totalHolders: r.totalHolders != null && !vazio ? num(r.totalHolders) : null, // 18/12: o 0 do relatório oco é falta de dado
    scoreNormalised: r.score_normalised != null ? num(r.score_normalised) : null,
    transferFeePct: num(r.transferFee?.pct),
    mutableMetadata: r.tokenMeta?.mutable === true,
    rugged: r.rugged === true,
    proprio: r._proprio === true,
    fontes: r._proprio ? r._fontes || {} : null, // 18/12: de onde veio cada dado quando não é do RugCheck
    curvaSol: Number.isFinite(r._curva?.solReal) ? r._curva.solReal : null, devMints: Number.isFinite(r._devMints) ? r._devMints : null,
    dangerRisks: risks.filter((x) => x.level === 'danger'),
    warnRisks: risks.filter((x) => x.level === 'warn'),
  };
}

// Os 6 pontos + extras. ok: true (passou), false (reprovou), null (sem dados, olhar manualmente)
export function runChecks(m, rug, cfg) {
  const f = cfg.filtros;
  const checks = [];
  const add = (id, label, ok, detail, permanent = true) => checks.push({ id, label, ok, detail, permanent });

  // 18/12: sem o campo no relatório, a checagem fica "sem dado" (null), não aprovada
  const semMint = rug.mintAuthority == null && rug.mintConhecida === false, semFreeze = rug.freezeAuthority == null && rug.freezeConhecida === false;
  add('mint', '1. Mint revogada', semMint ? null : rug.mintAuthority == null,
    semMint ? 'Sem dado: o RugCheck não informou' : rug.mintAuthority == null ? 'Ninguém pode criar mais tokens' : 'O criador ainda pode emitir tokens novos');

  add('freeze', '2. Freeze revogada', semFreeze ? null : rug.freezeAuthority == null,
    semFreeze ? 'Sem dado: o RugCheck não informou' : rug.freezeAuthority == null ? 'Ninguém pode congelar sua carteira' : 'O criador pode congelar carteiras e impedir a venda');

  // Regra obrigatória: sem confirmação de liquidez travada/queimada, não aprova.
  // Não é permanente: a liquidez pode ser travada ou queimada depois, então a moeda volta a ser checada.
  // 29/11: na curva da pump.fun ainda não existe liquidez para travar nem para medir: as duas checagens não se aplicam
  if (m.naCurva) add('lp', '3. Liquidez travada/queimada', null, `Na curva da pump.fun: ainda não tem liquidez para travar (não se aplica)${rug.curvaSol != null ? `. ${rug.curvaSol.toFixed(1).replace('.', ',')} SOL na curva` : ''}`, false);
  else if (rug.lpLockedPct == null) add('lp', '3. Liquidez travada/queimada', false, rug.vazio ? `Sem confirmação de que a liquidez está travada (${RUG_VAZIO_MSG})` : 'Sem confirmação de que a liquidez está travada', false);
  else add('lp', '3. Liquidez travada/queimada', rug.lpLockedPct >= f.lpTravadaMinPct,
    `${fmtPct(rug.lpLockedPct)} travada (mínimo ${f.lpTravadaMinPct}%)`, false);

  const holderProblems = [];
  if (rug.top10Pct != null && rug.top10Pct > f.top10MaxPct) holderProblems.push(`top 10 com ${fmtPct(rug.top10Pct)} (máx ${f.top10MaxPct}%)`);
  if (rug.maxHolderPct != null && rug.maxHolderPct > f.maiorHolderMaxPct) holderProblems.push(`maior carteira com ${fmtPct(rug.maxHolderPct)} (máx ${f.maiorHolderMaxPct}%)`);
  // 15/12 (Kerah): insider é inevitável; a quantidade de carteiras ligadas não reprova mais. O perigo é fatia grande +
  // concentrada + ainda não vendida, e isso vira alerta (insiderAlerts), não reprovação
  if ((rug.twinCount || 0) >= (f.bundleCarteirasMin ?? 7) && (rug.twinPct || 0) >= (f.bundlePctMin ?? 10)) holderProblems.push(`possível bundle: ${rug.twinCount} carteiras com fatias quase iguais (${fmtPct(rug.twinPct)} juntas)`);
  if ((rug.gemeas || 0) >= (f.carteirasGemeasMin ?? 15)) holderProblems.push(`${rug.gemeas} dos 20 maiores donos com fatias quase iguais (${fmtPct(rug.gemeasPct)} juntas): compra combinada espalhada`);
  if ((rug.clones || 0) >= (f.carteirasClonadasMin ?? 8)) holderProblems.push(`${rug.clones} dos maiores donos com exatamente o mesmo saldo (oferta picada em carteiras iguais)`);
  if (rug.totalHolders != null && rug.totalHolders < f.holdersMin) holderProblems.push(`só ${rug.totalHolders} holders (mín ${f.holdersMin})`);
  // 18/12: sem a lista de donos não dá para dizer que estão bem distribuídos: "sem dado" (null), não aprovado
  const semHolders = !holderProblems.length && rug.top10Pct == null;
  add('holders', '4. Holders bem distribuídos', semHolders ? null : holderProblems.length === 0,
    holderProblems.length ? holderProblems.join('; ') : semHolders ? `Sem dado: ${rug.vazio ? RUG_VAZIO_MSG : 'o RugCheck não trouxe os maiores donos'}` : `Top 10 com ${fmtPct(rug.top10Pct)}${rug.insiders > 0 ? `; ${rug.insiders} carteiras ligadas entre si${rug.insidersPct > 0 ? ` com ${fmtPct(rug.insidersPct)}` : ''}` : ', nenhuma carteira ligada detectada'}`,
    (rug.clones || 0) >= (f.carteirasClonadasMin ?? 8) || (rug.gemeas || 0) >= (f.carteirasGemeasMin ?? 15)); // clonadas e gêmeas reprovam de vez

  const devProblems = [];
  let devOk = true;
  if (rug.devPct == null) devOk = null;
  else if (rug.devPct > f.devMaxPct) { devOk = false; devProblems.push(`dev segura ${fmtPct(rug.devPct)} (máx ${f.devMaxPct}%)`); }
  if (rug.devPreviousTokens != null && rug.devPreviousTokens > f.devMaxTokensAnteriores) {
    devOk = false;
    devProblems.push(`dev já criou ${rug.devPreviousTokens} moedas (máx ${f.devMaxTokensAnteriores})`);
  }
  // Dev que já lançou moedas e todas morreram (nenhuma passou de US$ 30 mil de market cap): padrão de quem lança, despeja e repete (SENT, 6STAR em 16/11)
  if (rug.devPreviousTokens > 0 && rug.devPrevMaxMc != null && rug.devPrevMaxMc < (f.devAnterioresMcMinUsd ?? 30000)) {
    devOk = false;
    devProblems.push(`dev já lançou ${rug.devPreviousTokens} ${rug.devPreviousTokens === 1 ? 'moeda que morreu' : 'moedas que morreram'} (a maior chegou a ${fmtUsd(rug.devPrevMaxMc)})`);
  }
  // Dev (ou quem bancou a carteira dele) de um golpe que o Faro já viu
  if (rug.creator && cfg.__badDevs?.[rug.creator]) { devOk = false; devProblems.push(`mesmo dev de um golpe anterior (${cfg.__badDevs[rug.creator].symbol})`); }
  const devHist = rug.devPreviousTokens != null ? `${rug.devPreviousTokens} moedas anteriores` : rug.devMints != null ? `criou ${rug.devMints} moeda(s) (Jupiter); histórico completo: conferir no GMGN` : 'histórico: conferir no GMGN';
  add('dev', '5. Dev limpo', devOk,
    devProblems.length ? devProblems.join('; ') : rug.devPct == null ? `Carteira do dev não identificada; ${devHist}` : `Dev segura ${fmtPct(rug.devPct)}; ${devHist}`,
    devProblems.some((p) => /morre|golpe anterior/.test(p)));

  const liqRatio = m.mcapUsd > 0 ? (m.liquidityUsd / m.mcapUsd) * 100 : 0;
  const liqFalta = [m.liquidityUsd < f.liquidezMinimaUsd ? `abaixo do mínimo de ${fmtUsd(f.liquidezMinimaUsd)}` : null,
    liqRatio < f.liquidezSobreMarketCapMinPct ? `abaixo dos ${f.liquidezSobreMarketCapMinPct}% do market cap` : null].filter(Boolean);
  add('liquidez', '6. Liquidez saudável', m.naCurva ? null : liqFalta.length === 0,
    m.naCurva ? 'Na curva da pump.fun: sem liquidez para medir ainda (não se aplica)' : `${fmtUsd(m.liquidityUsd)} de liquidez para ${fmtUsd(m.mcapUsd)} de market cap (${fmtPct(liqRatio)}); mínimos: ${fmtUsd(f.liquidezMinimaUsd)} e ${f.liquidezSobreMarketCapMinPct}% do market cap${liqFalta.length ? ` — reprovou: ${liqFalta.join(' e ')}` : ''}`,
    false);

  const rcProblems = [];
  if (rug.rugged) rcProblems.push('RugCheck marcou como RUGADA');
  if (rug.transferFeePct > 0) rcProblems.push(`taxa escondida de ${fmtPct(rug.transferFeePct)} em cada transferência`);
  for (const d of rug.dangerRisks) rcProblems.push(d.name);
  if (rug.scoreNormalised != null && rug.scoreNormalised > f.rugcheckScoreMax) rcProblems.push(`risco ${rug.scoreNormalised}/100 (máx ${f.rugcheckScoreMax})`);
  const warns = rug.warnRisks.map((w) => w.name);
  if (rug.mutableMetadata) warns.push('Metadados podem ser alterados');
  // 18/12: relatório oco não diz nada sobre riscos: nem aprova (antes era ✓ "Risco ?/100") nem reprova (o "Low Liquidity"
  // dele é falta do dado da pool, e a reprovação aqui é permanente)
  if (rug.vazio) add('rugcheck', 'Sem alertas graves no RugCheck', null, `Sem dado: ${RUG_VAZIO_MSG}`, false);
  else add('rugcheck', 'Sem alertas graves no RugCheck', rcProblems.length === 0,
    rcProblems.length ? rcProblems.join('; ') : warns.length ? `Avisos leves: ${warns.join('; ')}` : `Risco ${rug.scoreNormalised ?? '?'}/100`);

  // 18/12 (pedido da Kerah): checagem própria (RugCheck fora do ar ou sem dados): cada checagem diz de onde veio o dado
  if (rug.proprio && rug.fontes) {
    const F = rug.fontes, junta = (...xs) => [...new Set(xs.filter(Boolean))].join(' + ') || null;
    const fonteDe = { mint: F.mint, freeze: F.mint, lp: m.naCurva ? (rug.curvaSol != null ? 'Blockchain' : null) : F.lp, holders: junta(F.holders, F.totalHolders),
      dev: junta(F.creator, F.devPct, F.devMints), rugcheck: 'Blockchain' };
    for (const c of checks) if (fonteDe[c.id]) c.fonte = fonteDe[c.id];
  }
  return checks;
}

// 04/12 (pedido da Kerah): tipos de rede social de uma lista de links (X, Telegram, Discord, Site). Nas 167 moedas
// aprovadas com gráfico, as com 3+ redes tiveram pico típico de +96% depois do Radar (sem nenhuma: +39%) e 35% seguiam
// vivas (sem nenhuma: 9%). Site .fun subiu mais (+97%), mas só 10% seguiam vivas: não ganha ponto a mais
export function redesDe(links = []) {
  const tipos = new Set(); let siteFun = false;
  for (const x of links || []) {
    const u = String(x?.url || '').toLowerCase(); if (!u) continue;
    const t = /x\.com|twitter/.test(u) ? 'X' : /t\.me|telegram/.test(u) ? 'Telegram' : /discord/.test(u) ? 'Discord' : 'Site';
    tipos.add(t); if (t === 'Site' && /^https?:\/\/[^/]+\.fun(\/|$|\?)/.test(u)) siteFun = true;
  }
  return { tipos: ['X', 'Telegram', 'Discord', 'Site'].filter((k) => tipos.has(k)), siteFun };
}
const REDES_MAX = 8;
const redesFrac = (n) => (n >= 3 ? 1 : n === 2 ? 5 / 8 : n === 1 ? 2 / 8 : 0);

// Nota de 0 a 100 para ordenar as aprovadas (segurança + força de compra)
export function scoreToken(m, rug) {
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const buyPressure = clamp((m.buyRatioH1 - 50) / 25); // 50% compras = 0, 75%+ = 1
  const volVsLiq = clamp(m.volumeH1 / Math.max(1, m.liquidityUsd) / 1.5); // girou 1,5x a liquidez em 1h = 1
  const trend = clamp(m.priceChangeH1 / 50); // +50% na hora = 1 (negativo = 0)
  rug = rug || {};
  const holders = rug.totalHolders ? clamp(Math.log10(rug.totalHolders) / 3.5) : 0.3; // ~3000 holders = 1
  const liq = clamp(Math.log10(Math.max(1, m.liquidityUsd)) / 6); // $1M = 1
  const safety = rug.scoreNormalised != null ? clamp(1 - rug.scoreNormalised / 100) : 0.5;
  const distribution = rug.top10Pct != null ? clamp(1 - rug.top10Pct / 40) : 0.5; // sem RugCheck ainda: neutro
  const n = (v) => (Number.isFinite(v) ? v : 0);
  const redes = Math.round(redesFrac(redesDe(m.socials).tipos.length) * REDES_MAX); // 04/12: até +8 pelas redes sociais
  const s = n(buyPressure) * 20 + n(volVsLiq) * 15 + n(trend) * 10 + n(holders) * 15 + n(liq) * 10 + n(safety) * 15 + n(distribution) * 15;
  return Math.min(100, Math.round(s) + redes);
}

// A mesma nota, peça por peça (o painel mostra "por que essa nota")
export function scoreParts(m, rug) {
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const n = (v) => (Number.isFinite(v) ? v : 0);
  rug = rug || {};
  const pct = (v) => `${Math.round(n(v))}%`;
  const usd = (v) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}k` : `$${Math.round(n(v))}`);
  const p = (label, max, frac, why) => ({ label, max, pts: Math.round(n(frac) * max), why });
  return [
    p('Força de compra', 20, clamp((m.buyRatioH1 - 50) / 25), `${pct(m.buyRatioH1)} das negociações da última hora foram compras (75%+ = nota cheia)`),
    p('Giro de volume', 15, clamp(m.volumeH1 / Math.max(1, m.liquidityUsd) / 1.5), `volume de ${usd(m.volumeH1)} na hora para ${usd(m.liquidityUsd)} de liquidez (1,5x = nota cheia)`),
    p('Tendência', 10, clamp(m.priceChangeH1 / 50), `preço ${m.priceChangeH1 >= 0 ? '+' : ''}${Math.round(n(m.priceChangeH1))}% na última hora (+50% = nota cheia)`),
    p('Holders', 15, rug.totalHolders ? clamp(Math.log10(rug.totalHolders) / 3.5) : 0.3, rug.totalHolders ? `${rug.totalHolders} carteiras (~3.000 = nota cheia)` : 'ainda sem dados do RugCheck'),
    p('Tamanho da liquidez', 10, clamp(Math.log10(Math.max(1, m.liquidityUsd)) / 6), `${usd(m.liquidityUsd)} (US$ 1M = nota cheia)`),
    p('Segurança (RugCheck)', 15, rug.scoreNormalised != null ? clamp(1 - rug.scoreNormalised / 100) : 0.5, rug.scoreNormalised != null ? `risco ${rug.scoreNormalised}/100 no RugCheck (0 = nota cheia)` : 'ainda sem dados do RugCheck'),
    p('Distribuição', 15, rug.top10Pct != null ? clamp(1 - rug.top10Pct / 40) : 0.5, rug.top10Pct != null ? `top 10 carteiras com ${pct(rug.top10Pct)} (quanto menos, melhor)` : 'ainda sem dados do RugCheck'),
    (() => { const r = redesDe(m.socials); return p('Redes sociais', REDES_MAX, redesFrac(r.tipos.length), r.tipos.length ? `${r.tipos.join(', ')}${r.siteFun ? ' (site .fun)' : ''} (3 redes = nota cheia)` : 'sem site, X, Telegram ou Discord ainda'); })(),
  ];
}

// Formato do gráfico (velas de 5 min: [ms, abre, máx, mín, fecha, vol])
//  - morta: caiu 50%+ do topo e o topo ficou para trás há 30 min ou mais
//  - reta: subiu 150%+ sem nenhuma correção de 10% no caminho (desenho típico de rug)
//  - organica: sobe, corrige (recuos de 10%+) e segura acima de 60% do topo
//  - lateral / nova: o resto, ou pouca vela para dizer
export function chartShape(c) {
  if (!Array.isArray(c) || c.length < 6) return { tipo: 'nova', msg: 'Pouco gráfico ainda para avaliar o formato' };
  let iHi = 0; c.forEach((x, i) => { if (x[2] >= c[iHi][2]) iHi = i; });
  const hi = c[iHi][2], last = c[c.length - 1][4];
  const fromTop = (1 - last / hi) * 100;
  const minsSinceTop = (c[c.length - 1][0] - c[iHi][0]) / 60000;
  let iLo = 0; for (let i = 0; i <= iHi; i++) if (c[i][3] <= c[iLo][3]) iLo = i;
  const lo = c[iLo][3], rise = lo > 0 ? (hi / lo - 1) * 100 : 0;
  // maior correção durante a subida (do fundo até o topo)
  let peak = 0, pull = 0;
  for (let i = iLo; i <= iHi; i++) { peak = Math.max(peak, c[i][2]); pull = Math.max(pull, (1 - c[i][3] / peak) * 100); }
  const p0 = (v) => `${Math.round(v)}%`;
  // 01/01 (Kerah): "morta" para ela é abaixo da fibo de 61,8% E sem movimento, ou a que despencou direto (golpe). O robô segue com a regra de antes
  // (50% abaixo do topo há 30 min) para não entrar; o selo do painel usa `fibo` e `despencou`
  const fibo = hi - (hi - lo) * 0.618; let pior = 0; for (let i = iHi; i < c.length; i++) { const j = Math.min(c.length - 1, i + 2); pior = Math.max(pior, (1 - c[j][4] / c[i][2]) * 100); }
  const despencou = fromTop >= 75 && pior >= 70;
  if (fromTop >= 50 && minsSinceTop >= 30) return { tipo: 'morta', fibo, despencou, msg: `Já passou do auge: está ${p0(fromTop)} abaixo do topo de ${Math.round(minsSinceTop)} min atrás` };
  if (rise >= 150 && pull < 10 && iHi - iLo >= 4) return { tipo: 'reta', msg: `Subiu ${p0(rise)} em linha reta, sem correção (maior recuo ${p0(pull)}): cara de rug` };
  if (rise >= 30 && pull >= 10 && fromTop <= 40) return { tipo: 'organica', msg: `Sobe e corrige (recuos de até ${p0(pull)}), ${p0(fromTop)} abaixo do topo` };
  return { tipo: 'lateral', msg: `Sem tendência clara (${p0(fromTop)} abaixo do topo)` };
}
export const SHAPE_LABEL = { morta: 'Morta', reta: 'Subida reta', organica: 'Orgânica', lateral: 'Lateral', nova: 'Nova' };

// Junta tudo e decide o status
export function analyze(m, rugReport, cfg) {
  const rug = summarizeRug(rugReport);
  if (!rug) return { status: 'aguardando', reasons: ['RugCheck sem resposta, tenta de novo na próxima rodada'], checks: [], permanent: false };
  const checks = runChecks(m, rug, cfg);
  const failed = checks.filter((c) => c.ok === false);
  // 18/12: relatório oco nunca aprova nem reprova de vez: fica aguardando o RugCheck indexar a moeda
  const permanent = !rug.vazio && failed.some((c) => c.permanent);
  const status = rug.vazio ? 'aguardando' : failed.length === 0 ? 'aprovada' : permanent ? 'reprovada' : 'aguardando';
  return {
    status,
    permanent,
    checks,
    reasons: rug.vazio ? [`${RUG_VAZIO_MSG}: tenta de novo na próxima rodada`] : failed.map((c) => `${c.label.replace(/^\d\.\s*/, '')}: ${c.detail}`),
    score: scoreToken(m, rug),
    scoreParts: scoreParts(m, rug),
    summary: rug,
    rug: {
      scoreNormalised: rug.scoreNormalised,
      totalHolders: rug.totalHolders,
      top10Pct: rug.top10Pct,
      lpLockedPct: rug.lpLockedPct,
      creator: rug.creator,
      devPct: rug.devPct,
      twinCount: rug.twinCount, twinPct: rug.twinPct,
    },
  };
}

// ---------- Monitoramento depois da aprovação / compra ----------

// Foto da segurança no momento da aprovação (ou da 1ª checagem de uma moeda da carteira)
export function baselineFrom(sum) {
  return {
    lpLockedPct: sum.lpLockedPct, top10Pct: sum.top10Pct, maxHolderPct: sum.maxHolderPct,
    devPct: sum.devPct, insiders: sum.insiders, scoreNormalised: sum.scoreNormalised, twinCount: sum.twinCount, twinPct: sum.twinPct,
    dangerNames: sum.dangerRisks.map((d) => d.name),
    mint: sum.mintAuthority != null, freeze: sum.freezeAuthority != null,
  };
}

// Sinais de golpe no contrato que MUDARAM depois da compra (o que já era assim na compra não conta).
// É isso que dispara a venda automática de 100%.
// "Liquidez destravada" sozinha não basta para vender: o RugCheck às vezes devolve 0% para várias moedas ao mesmo tempo
// (falha dele). Só conta se a liquidez caiu de verdade no mercado.
// 01/01/2027 (Kerah, LM): a checagem da seguida foi feita na curva da pump.fun e a moeda já saiu dela
export const saiuDaCurva = (t) => /^Na curva/.test(t?.seguidaCheck?.motivo || '') && !!t.dexId && t.dexId !== 'pumpfun' && !t.naCurva;
export const isLpSignal = (s) => /^liquidez destravada/.test(s);
export function scamSignals(base, sum, cfg) {
  if (!base || !sum) return [];
  const f = cfg.filtros;
  const out = [];
  if (sum.rugged) out.push('RugCheck marcou como rugada');
  if (base.mint === false && sum.mintAuthority != null) out.push('mint authority reativada (podem criar tokens novos)');
  if (base.freeze === false && sum.freezeAuthority != null) out.push('freeze authority reativada (podem congelar sua carteira)');
  if (base.lpLockedPct != null && base.lpLockedPct >= f.lpTravadaMinPct && sum.lpLockedPct != null && sum.lpLockedPct < f.lpTravadaMinPct) {
    out.push(`liquidez destravada (era ${base.lpLockedPct.toFixed(0)}%, agora ${sum.lpLockedPct.toFixed(0)}%)`);
  }
  // 26/11 (pedido da Kerah): dev com fatia pequena (menos de devFatiaMinPct, 5%) vendendo não é golpe; com isso o
  // risco dele até acaba (DEXDATA: dev com 3,9% zerou e a moeda seguiu de pé). Só vende se a fatia era grande
  // 27/11 (Zhaki): dev que ZEROU não vende a posição (mesma regra do selo: não é perigo). Só a venda parcial de fatia grande
  if (base.devPct != null && base.devPct >= (cfg.venda?.devFatiaMinPct ?? 5) && sum.devPct != null && sum.devPct >= 0.1 && sum.devPct <= base.devPct * 0.5) {
    out.push(`dev vendeu mais da metade (tinha ${base.devPct.toFixed(1)}%, agora ${sum.devPct.toFixed(1)}%)`);
  }
  return out;
}

// 30/11 (pedido da Kerah, caso Chadmas): volume de robô. Moeda com milhares de transações e quase nenhum dinheiro
// (1.768 transações em 5 min somando US$ 333, média de US$ 0,19) é robô fabricando movimento para subir nos rankings.
// Gente de verdade compra de alguns dólares para cima. Olha 5 min, 1 h e 6 h (dados da DexScreener, toda rodada)
const VR_TX = { m5: 100, h1: 300, h6: 1000 };
const VR_TXT = { m5: '5 min', h1: '1 h', h6: '6 h' };
export function volumeRobo(m, cfg = {}) {
  const C = cfg.filtros?.volumeRobo || {};
  if (C.ligado === false || !m?.periods) return null;
  const max = C.ticketMedioMaxUsd ?? 3, txMin = { ...VR_TX, ...(C.transacoesMin || {}) };
  for (const k of ['m5', 'h1', 'h6']) {
    const p = m.periods[k]; if (!p) continue;
    const tx = (p.buys || 0) + (p.sells || 0), vol = p.vol || 0;
    // volume US$ 0 com transações é falha de dado da DexScreener (QUANT, SLOP, QCAT em 30/11), não robô
    if (tx >= txMin[k] && vol > 0 && vol / tx < max) {
      return `Volume de robô: ${tx.toLocaleString('pt-BR')} transações em ${VR_TXT[k]} somando só ${fmtUsd(vol)} (média de US$ ${(vol / tx).toFixed(2).replace('.', ',')} por transação)`;
    }
  }
  return null;
}
// 30/11 (pedido da Kerah): o mesmo robô visto nas transações (GeckoTerminal, as 300 mais recentes):
// - microcompras: metade ou mais das transações abaixo de US$ 0,50
// - valores repetidos: a mesma carteira comprando e vendendo o mesmo valor (diferença de até 2%) 3 vezes ou mais,
//   somando 30% ou mais das transações (ex.: 687, 687, 689, 122, 122, 124...)
export function tradesRobo(trades, cfg = {}) {
  const C = cfg.filtros?.volumeRobo || {};
  if (C.ligado === false || !Array.isArray(trades)) return null;
  const tr = trades.filter((x) => Number.isFinite(x.usd) && x.usd > 0);
  const n = tr.length; if (n < (C.transacoesAmostraMin ?? 40)) return null;
  const micro = tr.filter((x) => x.usd < (C.microUsd ?? 0.5)).length;
  if (micro / n >= (C.microPct ?? 50) / 100) return `Volume de robô: ${micro} das últimas ${n} transações abaixo de US$ ${String(C.microUsd ?? 0.5).replace('.', ',')}`;
  const g = new Map();
  for (const x of tr) {
    if (x.usd < 1 || !x.from) continue;
    const k = `${x.from}|${Math.round(Math.log(x.usd) / Math.log(1.02))}`;
    g.set(k, (g.get(k) || 0) + 1);
  }
  let rep = 0; const ex = [];
  for (const [k, c] of g) if (c >= (C.repeticoesMin ?? 3)) { rep += c; ex.push([c, Math.pow(1.02, +k.split('|')[1])]); }
  if (rep / n >= (C.repetidasPct ?? 30) / 100) {
    const vals = ex.sort((a, b) => b[0] - a[0]).slice(0, 3).map(([c, v]) => `${c}x ~${fmtUsd(v)}`).join(', ');
    return `Volume de robô: ${rep} das últimas ${n} transações são a mesma carteira repetindo o mesmo valor (${vals})`;
  }
  return null;
}

// 04/12 (ideia da Kerah, caso Terrainia): dinheiro que entrou e saiu nos últimos min minutos, em dólar, a partir das
// negociações. A contagem do DexScreener (36 compras x 22 vendas) escondia que saíram 12,9 SOL contra 5,1 SOL entrando
export function fluxoDinheiro(trades, now = Date.now(), min = 5) {
  if (!Array.isArray(trades)) return null;
  const w = trades.filter((x) => x.at >= now - min * 60000 && Number.isFinite(x.usd) && (x.kind === 'buy' || x.kind === 'sell'));
  const c = w.filter((x) => x.kind === 'buy'), v = w.filter((x) => x.kind === 'sell');
  const compraUsd = c.reduce((a, x) => a + x.usd, 0), vendaUsd = v.reduce((a, x) => a + x.usd, 0);
  return { at: now, nC: c.length, nV: v.length, compraUsd: Math.round(compraUsd), vendaUsd: Math.round(vendaUsd),
    mediaC: c.length ? +(compraUsd / c.length).toFixed(2) : 0, mediaV: v.length ? +(vendaUsd / v.length).toFixed(2) : 0, saldoUsd: Math.round(compraUsd - vendaUsd) };
}
// Saída forte: vendas 1,5x as compras em dinheiro e saldo negativo de pelo menos max(US$ 30, 1% da liquidez)
export const saidaForte = (f, liq = 0) => !!f && f.vendaUsd >= f.compraUsd * 1.5 && -f.saldoUsd >= Math.max(30, liq * 0.01);

// 04/12 (pedido da Kerah, caso SUZY): grupo entrando. Várias carteiras diferentes comprando quase o mesmo valor em
// poucos segundos (na SUZY, 6 carteiras novas pagas pela mesma carteira-mãe compraram 0,843 SOL 24 vezes em ~10 s e o
// preço foi a 10x em 25 min). Só olha as compras dos últimos janelaMin minutos. Devolve null ou o grupo mais forte
export function grupoEntrando(trades, C = {}, now = Date.now()) {
  if (!Array.isArray(trades)) return null;
  const desde = now - (C.janelaMin ?? 10) * 60000, minUsd = C.compraMinUsd ?? 20, seg = (C.janelaSeg ?? 60) * 1000;
  const compras = trades.filter((x) => x.kind === 'buy' && x.from && Number.isFinite(x.usd) && x.usd >= minUsd && x.at >= desde);
  // mesmo valor = até 2% de diferença (faixas de 2%, juntando a faixa vizinha)
  const faixa = (u) => Math.round(Math.log(u) / Math.log(1.02));
  let melhor = null;
  for (const base of compras) {
    const f = faixa(base.usd);
    const junto = compras.filter((x) => Math.abs(faixa(x.usd) - f) <= 1 && Math.abs(x.at - base.at) <= seg);
    const cart = new Set(junto.map((x) => x.from));
    if (cart.size >= (C.carteirasMin ?? 4) && junto.length >= (C.comprasMin ?? 6) && (!melhor || junto.length > melhor.compras)) {
      melhor = { carteiras: cart.size, compras: junto.length, usd: +(junto.reduce((a, x) => a + x.usd, 0) / junto.length).toFixed(2),
        totalUsd: Math.round(junto.reduce((a, x) => a + x.usd, 0)), primeiraAt: Math.min(...junto.map((x) => x.at)), lista: [...cart].slice(0, 10) };
    }
  }
  return melhor;
}

// 30/11 (pedido da Kerah): nota do raio-x dos donos (0 a 100). Começa em 100 e perde pontos por cada sinal de risco
// aprendido nos casos RSI (compra combinada, despejo junto) e PUMPCAT (carteiras-robô que entram cedo e saem aos poucos)
export function notaRaioX(rx, m = {}, cfgRede = {}) {
  if (!rx?.donos) return null;
  const f = (x) => x.toFixed(1).replace('.', ',');
  const mot = []; let nota = 100;
  const tira = (pts, txt) => { nota -= pts; mot.push({ pts: -pts, txt }); };
  const bom = (txt) => mot.push({ pts: 0, txt, bom: true });
  // 10/12: o raio-x passou a olhar os 20 maiores donos. As contas de "10 maiores" continuam nos 10 maiores
  const d20 = [...rx.donos].sort((a, b) => b.pct - a.pct), d = d20.slice(0, 10), top = d.reduce((a, x) => a + x.pct, 0);
  const bots = d.filter((x) => x.ativa).reduce((a, x) => a + x.pct, 0);
  const novas = d.filter((x) => !x.ativa && x.idadeH != null && x.idadeH < 72).reduce((a, x) => a + x.pct, 0);
  const maxC = Math.max(0, ...(rx.comum || []).map((c) => c.n));
  if (maxC >= 3) tira(35, `${maxC} dos maiores donos receberam SOL da mesma carteira (compra combinada)`);
  else if (maxC === 2) tira(12, '2 dos maiores donos receberam SOL da mesma carteira');
  if (rx.vendidoPct >= 5) tira(30, `os maiores donos já venderam ${f(rx.vendidoPct)}% da moeda desde o raio-x`);
  else if (rx.vendidoPct >= 2) tira(12, `os maiores donos começaram a vender (${f(rx.vendidoPct)}% da moeda)`);
  if (top >= 35) tira(25, `10 maiores donos com ${f(top)}%`); else if (top >= 25) tira(15, `10 maiores donos com ${f(top)}%`); else if (top >= 18) tira(5, `10 maiores donos com ${f(top)}%`); else bom(`bem espalhada: 10 maiores donos com ${f(top)}%`);
  if (bots >= 10) tira(15, `${f(bots)}% com carteiras-robô (1.000+ transações), que costumam vender cedo`); else if (bots >= 6) tira(8, `${f(bots)}% com carteiras-robô (1.000+ transações)`);
  if (novas >= 5) tira(10, `${f(novas)}% com carteiras criadas há menos de 3 dias`);
  { const g = new Map(); for (const x of d) if (x.ui > 0) { const k = x.ui.toFixed(0); g.set(k, (g.get(k) || 0) + 1); }
    const cl = Math.max(0, ...g.values()); if (cl >= 5) tira(40, `${cl} dos 10 maiores donos com exatamente o mesmo saldo (carteiras clonadas)`);
    // 04/12 (caso DAMIEN): fatias QUASE iguais. 9 dos 10 maiores donos com 0,83% a 0,86% cada, pagos por corretora (sem
    // origem em comum). Era um pacote de 106 carteiras que vendeu tudo no mesmo segundo. Conta a maior turma de donos
    // pequenos (até 2%) com saldo a até 4% uns dos outros
    else { const pq = d.filter((x) => x.ui > 0 && x.pct < 2).map((x) => x.ui).sort((a, b) => a - b); let best = 0;
      for (let i = 0, j = 0; j < pq.length; j++) { while (pq[j] > pq[i] * 1.04) i++; best = Math.max(best, j - i + 1); }
      if (best >= 7) tira(35, `${best} dos 10 maiores donos com quase o mesmo saldo (pacote de carteiras, como na DAMIEN)`); } }
  if (rx.liqUsd > 0 && rx.soltaUsd / rx.liqUsd >= 0.3) tira(10, `${Math.round((rx.soltaUsd / rx.liqUsd) * 100)}% da liquidez sem trava (pode ser retirada)`);
  const mc = m.mcapUsd || m.fdvUsd || 0, lm = m.liquidityUsd > 0 && mc > 0 ? m.liquidityUsd / mc : null;
  if (lm != null && lm < 0.08) tira(10, `liquidez fina: ${Math.round(lm * 100)}% do valor de mercado`);
  if (!maxC) bom('sem origem de SOL em comum entre os maiores donos');
  // 10/12 (pedido da Kerah, caso cryptoshekel): REDE DE CARTEIRAS de um mesmo dono. Vira regra: moeda com rede não entra
  // no Radar (e sai se a rede aparecer depois); na carteira dela vira Perigo com aviso no celular, sem vender sozinho
  const R = { redeMinCarteiras: 5, redeMinPct: 10, origemMin: 3, pacoteMin: 8, pacoteFaixa: 1.10, pacoteMinPct: 8, pacoteFatiaMaxPct: 3, ...(cfgRede || {}) };
  let rede = null;
  const rg = (rx.redes || []).find((x) => x.n >= R.redeMinCarteiras && x.pct >= R.redeMinPct);
  if (rg) rede = `rede de ${rg.n} carteiras ligadas entre si com ${f(rg.pct)}% da moeda (RugCheck)`;
  // 10/12 (Kerah: ABTC com 14, 47 e 422 carteiras ligadas e BITBUX com insiders de 18%): soma de TODAS as redes do RugCheck.
  // Muitas carteiras ligadas (mesmo com fatia pequena) ou insiders somando muito da moeda também contam como rede
  const totN = (rx.redes || []).reduce((a, x) => a + (x.n || 0), 0), totP = Math.max(rx.insidersPct || 0, (rx.redes || []).reduce((a, x) => a + (x.pct || 0), 0));
  // 01/01/2027 10:56 (Kerah, SSP: 24 carteiras ligadas com 3,8% da moeda davam Perigo e nota 0): muita carteira com fatia pequena é só Atenção.
  // Vira rede a partir de redeFatiaMinPct (5%). E insiders são essas mesmas carteiras: antes tiravam pontos duas vezes
  if (!rede && totN >= (R.redeTotalCarteiras ?? 20) && totP >= (R.redeFatiaMinPct ?? 5)) rede = `${totN} carteiras ligadas entre si (insiders do RugCheck) com ${f(totP)}% da moeda`;
  if (!rede && totP >= (R.insidersTotalPct ?? 10)) rede = `insiders (carteiras ligadas entre si) com ${f(totP)}% da moeda`;
  // 10/12 (FOREST): o dev passou moedas para várias carteiras (sem vender): a fatia dele virou uma rede
  if (!rede && rx.devPassou && rx.devPassou.carteiras >= (R.devPassouCarteiras ?? 3)) rede = `o dev passou ${f(rx.devPassou.pct)}% da moeda para ${rx.devPassou.carteiras} outras carteiras (sem vender)`;
  const cm = [...(rx.comum || [])].sort((a, b) => b.n - a.n)[0];
  if (!rede && cm && cm.n >= R.origemMin) rede = `${cm.n} dos 20 maiores donos receberam SOL da mesma carteira (${f(cm.pct)}% da moeda juntos)`;
  if (!rede) {
    // turma de donos médios (até pacoteFatiaMaxPct% cada) com saldos a até 10% uns dos outros, entre os 20 maiores
    const pq = d20.filter((x) => x.ui > 0 && x.pct >= 0.2 && x.pct <= R.pacoteFatiaMaxPct).sort((a, b) => a.ui - b.ui);
    let bi = 0, bj = -1;
    for (let i = 0, j = 0; j < pq.length; j++) { while (pq[j].ui > pq[i].ui * R.pacoteFaixa) i++; if (j - i > bj - bi) { bi = i; bj = j; } }
    const turma = pq.slice(bi, bj + 1), soma = turma.reduce((a, x) => a + x.pct, 0);
    if (turma.length >= R.pacoteMin && soma >= R.pacoteMinPct) rede = `${turma.length} dos 20 maiores donos com fatias quase iguais (${f(turma[0].pct)}% a ${f(turma.at(-1).pct)}% cada, ${f(soma)}% juntos): cara de carteiras de um mesmo dono`;
  }
  const ligadas = totN > 0 || totP > 0 ? { n: totN, pct: +totP.toFixed(2) } : null;
  if (!/ligadas entre si/.test(rede || '') && totP >= 3) tira(10, `${totN ? `${totN} carteiras ligadas entre si` : 'carteiras ligadas entre si'} com ${f(totP)}% da moeda`);
  if (rede) { nota -= 40; mot.unshift({ pts: -40, txt: `REDE DE CARTEIRAS: ${rede}` }); }
  return { nota: Math.max(0, Math.min(100, Math.round(nota))), motivos: mot, bundle: maxC >= 3 || !!rede, bundleSemRede: maxC >= 3, rede, top, bots, novas, ligadas };
}

// 30/11 (pedido da Kerah): lista negra. Dev ou donos grandes que já fizeram golpe antes
// 01/01/2027 14:30 (Kerah, Paradigm: "já falei disso várias vezes"): carteira de despejo que é só da ECHO não é Perigo, não zera a nota, não toca alarme, não conta como alerta e não vende.
// Com outra junto (MiaoMiao, SHEEP...) ou dev com golpe antigo, continua Perigo
export const soEcho = (msg) => { const g = /carteiras? de despejo de golpes anteriores \(([^)]*)\)/.exec(msg || '')?.[1]; return !!g && g.split(';').every((x) => x.split(',').some((y) => y.trim().toUpperCase() === 'ECHO')); };
export const daEcho = (a) => a?.id === 'lista-negra' ? soEcho(a.msg) : a?.id === 'primeira-fatia' && (a.quem || []).some((y) => String(y).toUpperCase() === 'ECHO');
export function golpeCheck(sum, lista, mint = null) { const g = golpeVer(sum, lista, mint); if (mint && sum?.holders?.length) anotarDespejo(mint, g); return g; } // anota para medir quanto cada % pesa (despejo.mjs)
function golpeVer(sum, lista, mint) {
  if (!sum || !lista || !Object.keys(lista).length) return null;
  // 30/11: a moeda do próprio golpe não conta (a RSI aparecia com "dev já fez golpe antes (RSI)")
  if (mint) lista = Object.fromEntries(Object.entries(lista).filter(([, x]) => !(x.moedas || []).some((m) => m.mint === mint)));
  const nome = (x) => [...new Set((x.moedas || []).map((m) => m.sym).filter(Boolean))].slice(0, 3).join(', ') || 'outra moeda';
  if (sum.creator && lista[sum.creator]) return `Dev já fez golpe antes (${nome(lista[sum.creator])}): está na lista negra`;
  const achados = (sum.holders || []).filter((h) => h.owner && h.pct >= 0.5 && lista[h.owner]);
  const pct = achados.reduce((a, h) => a + h.pct, 0);
  if (achados.length && pct >= 1) return `${achados.length} ${achados.length === 1 ? 'carteira' : 'carteiras'} de despejo de golpes anteriores (${[...new Set(achados.map((h) => nome(lista[h.owner])))].join('; ')}) com ${pct.toFixed(1).replace('.', ',')}% desta moeda`;
  return null;
}

// 10/12 (pedido da Kerah, caso NOVA): a PRIMEIRA FATIA de uma carteira da lista negra numa moeda que
// está na carteira é o sinal de saída. Na NOVA, a carteira de despejo da AMERICA vendeu 8,9% às 18h20
// e 35 min depois tinha zerado, com o preço −78% do topo — quem esperou a segunda fatia já estava
// abaixo do preço de saída dela. `reg` é o registro por moeda, persistido no estado:
// { [carteira]: { picoPct, alertadoEm } }. Devolve os eventos novos desta leitura; quem chama avisa.
// A mesma exclusão do golpeCheck vale: carteira que entrou na lista por causa DESTA moeda não conta.
export function primeiraFatia(sum, lista, reg, quedaPct = 5, mint = null) {
  if (!sum || !lista || !Object.keys(lista).length || !reg) return [];
  if (sum.vazio || !(sum.holders || []).length) return []; // 18/12: lista de donos vazia não é "todo mundo vendeu"
  const naLista = (w) => lista[w] && !(mint && (lista[w].moedas || []).some((m) => m.mint === mint));
  const donos = (sum.holders || []).filter((h) => h.owner && h.pct >= 0.5 && naLista(h.owner));
  const vistos = new Set(donos.map((h) => h.owner));
  const out = [];
  for (const h of donos) {
    const r = reg[h.owner];
    if (!r) { reg[h.owner] = { picoPct: h.pct }; continue; }
    if (h.pct > r.picoPct) r.picoPct = h.pct;
    if (!r.alertadoEm && r.picoPct > 0 && h.pct <= r.picoPct * (1 - quedaPct / 100)) {
      r.alertadoEm = Date.now();
      out.push({ owner: h.owner, tinhaPct: r.picoPct, agoraPct: h.pct, vendeuPct: (1 - h.pct / r.picoPct) * 100, sumiu: false });
    }
  }
  // Sumiu da lista dos maiores donos tendo registro: vendeu/transferiu o bastante pra sair da foto
  for (const [w, r] of Object.entries(reg)) {
    if (!vistos.has(w) && !r.alertadoEm && r.picoPct >= 1) {
      r.alertadoEm = Date.now();
      out.push({ owner: w, tinhaPct: r.picoPct, agoraPct: 0, vendeuPct: 100, sumiu: true });
    }
  }
  return out;
}

// 31/12: "liquidez sumiu" só vale depois de olhar todos os pares da moeda. Devolve o mercado certo e se a queda foi conferida (sem leitura, não confirma)
export async function conferirLiquidez(t, m, pares, now = Date.now()) {
  if (!(t.entryLiquidityUsd > 0) || !(m.liquidityUsd < t.entryLiquidityUsd * 0.2)) return { m, sumiu: false };
  const L = await pares(t.mint).catch(() => null); if (!L?.length) return { m, sumiu: false, semLeitura: true };
  const n = summarizeMarket(L, now); return n.liquidityUsd > m.liquidityUsd && n.liquidityUsd >= t.entryLiquidityUsd * 0.2 ? { m: n, sumiu: false, corrigida: true } : { m, sumiu: true };
}

// Alertas a partir do mercado (roda toda rodada, não gasta RugCheck)
export function marketAlerts(t, m) {
  const out = [];
  if (t.entryLiquidityUsd) {
    const drop = (1 - m.liquidityUsd / t.entryLiquidityUsd) * 100;
    if (drop >= 80) out.push({ id: 'liq-sumiu', level: 'danger', msg: `Liquidez sumiu (-${drop.toFixed(0)}%). Possível rug` });
    else if (drop >= 50) out.push({ id: 'liq-caiu', level: 'danger', msg: `Liquidez caiu ${drop.toFixed(0)}% desde a referência` });
  }
  if (t.maxPriceUsd && m.priceUsd) {
    const fromTop = (1 - m.priceUsd / t.maxPriceUsd) * 100;
    if (fromTop >= 50) out.push({ id: 'preco-topo', level: 'warn', msg: `Preço ${fromTop.toFixed(0)}% abaixo da máxima` });
  }
  if (m.buysH1 + m.sellsH1 >= 30 && m.buyRatioH1 < 35) {
    out.push({ id: 'vendas', level: 'warn', msg: `Vendas dominando a última hora (só ${m.buyRatioH1.toFixed(0)}% compras)` });
  }
  return out;
}

// Alertas comparando o RugCheck de agora com a foto da aprovação
export function rugAlerts(base, sum, cfg) {
  const f = cfg.filtros;
  const out = [];
  if (sum.rugged) out.push({ id: 'rugged', level: 'danger', msg: 'RugCheck marcou como RUGADA' });
  if (sum.mintAuthority != null) out.push({ id: 'mint', level: 'danger', msg: 'Mint authority ativa: podem emitir tokens novos' });
  if (sum.freezeAuthority != null) out.push({ id: 'freeze', level: 'danger', msg: 'Freeze authority ativa: podem congelar sua carteira' });
  if (sum.lpLockedPct == null || sum.lpLockedPct < f.lpTravadaMinPct) {
    out.push({ id: 'lp', level: 'danger', msg: sum.lpLockedPct == null ? 'Não dá mais para confirmar a liquidez travada' : `Liquidez destravada: só ${sum.lpLockedPct.toFixed(0)}% travada` });
  }
  const newDanger = sum.dangerRisks.map((d) => d.name).filter((n) => !(base?.dangerNames || []).includes(n));
  if (newDanger.length) out.push({ id: 'risco-novo', level: 'danger', msg: `Novo alerta grave no RugCheck: ${newDanger.join('; ')}` });
  if (base) {
    if (base.devPct != null && sum.devPct != null && base.devPct - sum.devPct >= 1) {
      const grande = base.devPct >= (cfg.venda?.devFatiaMinPct ?? 5);
      // 27/11 (pedido da Kerah, Zhaki subiu +2700% depois do dev vender): dev que ZEROU não é perigo. O risco de venda
      // dele acabou; a queda da venda já aparece nos alertas de mercado (liquidez e preço)
      if (sum.devPct < 0.1) out.push({ id: 'dev-vendendo', level: 'info', msg: `Dev saiu de vez: tinha ${base.devPct.toFixed(1)}%, agora 0%. O risco de venda dele acabou` });
      else out.push(grande
        ? { id: 'dev-vendendo', level: 'danger', msg: `Dev vendendo: tinha ${base.devPct.toFixed(1)}%, agora ${sum.devPct.toFixed(1)}%` }
        : { id: 'dev-vendendo', level: 'info', msg: `Dev ${sum.devPct < 0.1 ? 'saiu' : 'vendendo'}: tinha só ${base.devPct.toFixed(1)}%, agora ${sum.devPct.toFixed(1)}%. Fatia pequena: não é golpe${sum.devPct < 0.1 ? ', e o risco de venda dele acabou' : ''}` });
    }
    if (sum.top10Pct != null && base.top10Pct != null && (sum.top10Pct - base.top10Pct >= 10 || (sum.top10Pct > f.top10MaxPct && base.top10Pct <= f.top10MaxPct))) {
      out.push({ id: 'concentracao', level: 'warn', msg: `Holders concentrando: top 10 foi de ${base.top10Pct.toFixed(0)}% para ${sum.top10Pct.toFixed(0)}%` });
    }
  }
    // Mantido de propósito: a regra de venda "Perdeu a estrutura e ..." (dumpReason) usa este alerta. Mexer nela é regra de venda
    if (base && sum.insiders > (base.insiders || 0)) {
      out.push({ id: 'insiders', level: 'warn', msg: `Apareceram ${sum.insiders} carteiras ligadas entre si (insiders)` });
    }
  if (sum.scoreNormalised != null && sum.scoreNormalised > f.rugcheckScoreMax) {
    out.push({ id: 'score', level: 'warn', msg: `Risco no RugCheck subiu para ${sum.scoreNormalised}/100` });
  }
  return out;
}

// Junta os alertas, mantendo a hora em que cada um apareceu pela primeira vez
// Rede de carteiras ligadas: só Atenção fora da carteira e, na carteira da Kerah, com nota dos donos acima de 30 (01/01/2027 13:51). Até 30, ou sem nota, é Perigo
export const redeSoAtencao = (t, R) => R?.soAlerta === true && (!t?.held || t?.raiox?.nota > 30);
export function mergeSafety(prev, alerts, now) {
  const firstSeen = new Map((prev?.alerts || []).map((a) => [a.id, a.at]));
  const list = alerts.map((a) => ({ ...a, at: firstSeen.get(a.id) || a.at || now }));
  // 'info' (ex.: o robô vendeu numa queda de preço) não muda o nível de risco da moeda
  const level = list.some((a) => a.level === 'danger') ? 'danger' : list.some((a) => a.level === 'warn') ? 'warn' : 'ok';
  return { level, alerts: list, checkedAt: now };
}

// ---------- Sua operação (a partir das transações da carteira) ----------
const soldTokensFor = (sells) => sells.reduce((a, o) => a - o.tokens, 0);
// 25/11: preço do SOL só vale se for plausível. Moeda cujo par não é contra SOL (ex.: Zolana) dava um "preço do SOL"
// absurdo (priceUsd / priceNative) e o resultado dela virou +US$ 93 mil. Fora da faixa, usa o preço de referência do SOL
export const solOk = (x) => Number.isFinite(x) && x > 20 && x < 2000;
export function positionFrom(ops, heldAmount, priceNative, priceUsd, solRef = null) {
  const parSol = priceNative > 0 ? priceUsd / priceNative : null;
  // 30/12: um par contra outra coisa pode dar um número "plausível" (ex.: US$ 940). Com o preço real do SOL em mãos, o do par só vale se bater com ele
  const parBate = solOk(parSol) && (!solOk(solRef) || Math.abs(parSol / solRef - 1) < 0.25);
  const solUsd = parBate ? parSol : solOk(solRef) ? solRef : null;
  const valueSol = solUsd === parSol ? heldAmount * (priceNative || 0) : solUsd && priceUsd > 0 ? (heldAmount * priceUsd) / solUsd : 0;
  const base = { amount: heldAmount, valueSol, valueUsd: solUsd ? valueSol * solUsd : null, solUsd };
  const buys = (ops || []).filter((o) => o.tokens > 0 && o.sol < 0);
  const sells = (ops || []).filter((o) => o.tokens < 0 && o.sol > 0);
  if (!buys.length) return { ...base, known: false };
  const spentSol = buys.reduce((a, o) => a - o.sol, 0);
  const bought = buys.reduce((a, o) => a + o.tokens, 0);
  const receivedSol = sells.reduce((a, o) => a + o.sol, 0);
  const prices = buys.map((o) => -o.sol / o.tokens);
  const avg = spentSol / bought;
    // Posição aberta depois de sair e entrar de novo: o preço médio e o custo são só da operação aberta agora
    // (antes misturava com a operação anterior e o lucro/prejuízo, o stop e a escada ficavam errados)
    const runBuys = (() => { if (!(heldAmount > 0)) return buys; let net = 0, run = []; for (const o of [...(ops || [])].filter((x) => x.tokens).sort((a, b) => a.at - b.at)) { if (net <= heldAmount * 0.01) { net = 0; run = []; } net += o.tokens; if (o.tokens > 0 && o.sol < 0) run.push(o); } return run.length ? run : buys; })();
  const pnlSol = valueSol + receivedSol - spentSol;
  const usd = (v) => (solUsd ? v * solUsd : null);
  // Em dólar, cada compra/venda vale pelo preço do SOL da hora em que aconteceu (quando conhecido)
  const atUsd = (o) => Math.abs(o.sol) * (solOk(o.solUsd) ? o.solUsd : solUsd || 0);
  const spentUsdHist = buys.reduce((a, o) => a + atUsd(o), 0);
  const receivedUsdHist = sells.reduce((a, o) => a + atUsd(o), 0);
  const avgUsdAll = spentUsdHist / (buys.reduce((a, o) => a + o.tokens, 0) || 1);
  const avgUsd = runBuys.reduce((a, o) => a + atUsd(o), 0) / (runBuys.reduce((a, o) => a + o.tokens, 0) || 1);
  // Realizado: o que já foi vendido, comparado com o preço médio de compra
  const soldTokens = sells.reduce((a, o) => a - o.tokens, 0);
  const realizedSol = receivedSol - soldTokens * avg;
  // Em aberto: o que você ainda tem, comparado com o preço médio
  const avgRun = runBuys.reduce((a, o) => a - o.sol, 0) / (runBuys.reduce((a, o) => a + o.tokens, 0) || 1);
  const costOpenSol = heldAmount * avgRun;
  const openPnlSol = valueSol - costOpenSol;
  return {
    ...base, known: true,
    realizedSol, realizedUsd: receivedUsdHist - soldTokensFor(sells) * avgUsdAll,
    receivedUsd: receivedUsdHist,
    costOpenSol, costOpenUsd: heldAmount * avgUsd,
    openPnlSol,
    openPnlUsd: solUsd ? valueSol * solUsd - heldAmount * avgUsd : null,
    openPnlPct: heldAmount * avgUsd > 0 && solUsd ? ((valueSol * solUsd - heldAmount * avgUsd) / (heldAmount * avgUsd)) * 100 : 0,
    spentSol, spentUsd: spentUsdHist, receivedSol,
    avgPriceSol: avgRun, avgPriceUsd: avgUsd, runBuys: runBuys.length,
    minPriceUsd: usd(Math.min(...prices)), maxPriceUsd: usd(Math.max(...prices)),
    pnlSol, pnlUsd: solUsd ? valueSol * solUsd + receivedUsdHist - spentUsdHist : null,
    pnlPct: spentUsdHist ? ((valueSol * (solUsd || 0) + receivedUsdHist - spentUsdHist) / spentUsdHist) * 100 : 0,
    buys: buys.length, sells: sells.length,
    firstBuyAt: Math.min(...buys.map((o) => o.at)), lastBuyAt: Math.max(...buys.map((o) => o.at)),
  };
}

// 15/12 (pedido da Kerah): análise de insiders. "Insider é inevitável, o perigo é fatia grande + concentrada + ainda não
// vendida". `reg` fica guardado na moeda: { base: soma da 1ª leitura, donos: { carteira: { pico, ult } }, avisados }.
// Só alerta, não reprova nem vende. Devolve { alerts, eventos } (eventos = primeira fatia de insider concentrado)
export function insiderAlerts(reg, sum, cfg = {}) {
  const I = { normalPct: 3, alertaPct: 10, fortePct: 15, maiorPct: 3, grandePct: 1, fatiaVigiaPct: 2, quedaPct: 5, crescePp: 5, ...(cfg.insiders || {}) };
  const alerts = [], eventos = [];
  if (!sum || !reg || !Array.isArray(sum.insiderDonos)) return { alerts, eventos };
  if (sum.vazio || !(sum.holders || []).length) return { alerts, eventos }; // 18/12: sem donos no relatório, nada a comparar
  const f = (x) => x.toFixed(1).replace('.', ',');
  const soma = sum.insidersPct || 0, donos = sum.insiderDonos;
  const maior = donos.reduce((m, h) => (h.pct > (m?.pct || 0) ? h : m), null);
  if (reg.base == null) reg.base = soma;
  reg.donos ||= {}; reg.avisados ||= {};
  // 1. Quanto do supply
  // Tudo 'warn' ou 'info': 'danger' tira do Radar e zera a nota, e a análise de insiders é só alerta (pedido dela)
  if (soma >= I.fortePct) alerts.push({ id: 'insiders-soma', level: 'warn', msg: `Insiders seguram ${f(soma)}% da moeda (${donos.length} carteiras): fatia muito grande` });
  else if (soma >= I.alertaPct) alerts.push({ id: 'insiders-soma', level: 'warn', msg: `Insiders seguram ${f(soma)}% da moeda (${donos.length} carteiras)` });
  else if (soma > I.normalPct) alerts.push({ id: 'insiders-soma', level: 'info', msg: `Insiders com ${f(soma)}% da moeda (${donos.length} carteiras): acima do normal (até ${I.normalPct}%), abaixo do alerta (${I.alertaPct}%)` });
  // 2. Concentração
  if (maior && maior.pct >= I.maiorPct) alerts.push({ id: 'insiders-concentrado', level: 'warn', msg: `Uma carteira insider sozinha tem ${f(maior.pct)}% (${maior.owner.slice(0, 4)}…): fatia concentrada` });
  // 3. Comportamento (insiders de 1%+)
  const agora = new Map(donos.map((h) => [h.owner, h.pct]));
  let distribuindo = 0, guardado = 0, guardadoPct = 0;
  for (const h of donos.filter((x) => x.pct >= I.grandePct)) {
    const r = (reg.donos[h.owner] ||= { pico: h.pct, ult: h.pct });
    if (h.pct > r.pico) r.pico = h.pct;
    const caiu = r.pico > 0 ? (1 - h.pct / r.pico) * 100 : 0;
    if (caiu >= I.quedaPct) {
      distribuindo++;
      if (r.pico >= I.fatiaVigiaPct && !r.primeiraFatia) { r.primeiraFatia = Date.now(); eventos.push({ owner: h.owner, tinhaPct: r.pico, agoraPct: h.pct, sumiu: false }); }
    } else if (h.pct >= I.maiorPct) { guardado++; guardadoPct += h.pct; }
    r.ult = h.pct;
  }
  // insider grande que sumiu dos maiores donos: vendeu ou transferiu tudo
  for (const [w, r] of Object.entries(reg.donos)) {
    if (agora.has(w) || r.sumiu) continue;
    r.sumiu = Date.now();
    if (r.pico >= I.fatiaVigiaPct && !r.primeiraFatia) { r.primeiraFatia = r.sumiu; eventos.push({ owner: w, tinhaPct: r.pico, agoraPct: 0, sumiu: true }); }
  }
  if (distribuindo) alerts.push({ id: 'insiders-distribuindo', level: 'info', msg: `${distribuindo} insider${distribuindo > 1 ? 's' : ''} vendendo em fatias (distribuição)` });
  if (guardado) alerts.push({ id: 'insiders-guardado', level: 'warn', msg: `Risco guardado: ${guardado} insider${guardado > 1 ? 's' : ''} parado${guardado > 1 ? 's' : ''} com ${f(guardadoPct)}% sem vender` });
  // 4. Crescimento depois
  if (soma - reg.base >= I.crescePp) alerts.push({ id: 'insiders-crescendo', level: 'warn', msg: `Grupo se posicionando: insiders foram de ${f(reg.base)}% para ${f(soma)}% desde a primeira leitura` });
  return { alerts, eventos };
}
