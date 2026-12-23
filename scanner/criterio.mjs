// 23/12 (Kerah): os critérios DELA para copiar uma carteira, num lugar só. Usado pelo "Achar carteiras" (scanner/achar.mjs)
// e pelas Candidatas (scanner/candidata.mjs). "Vale testar" só sai com TUDO medido; o que falta aparece escrito no card.
// Medidas em 14 dias. Cuidado com as unidades do Dexploit: token_amount não tem documentação, ver unidade()
import { classificar } from './seletividade.mjs';
export const C = { diasMin: 6, giroMax: 20, giroRobo: 30, comprasMoeda: 30, operacoesRobo: 100, rajada: 10, usdDiaMin: 25, holdMin: 5, lixoMax: 35, lixoMinN: 8, entradas: 20, moedasMin: 8, tiroUnico: 0.85, tiroForte: 0.5, pequenaUsd: 100, minUsd: 5 };
const DIA = 86400000, FORA = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const r1 = (v) => +Number(v).toFixed(1);

// tr: negociações do Dexploit (já sem repetição e dentro da janela). completo: a leitura chegou ao começo da janela
export function porMoeda(tr) {
  const M = {};
  for (const t of [...tr].sort((a, b) => a.timestamp - b.timestamp)) {
    const sol = Math.abs(Number(t.sol_amount)), tok = Math.abs(Number(t.token_amount)); if (!t.mint || FORA.has(t.mint) || !Number.isFinite(sol)) continue;
    const m = (M[t.mint] ||= { mint: t.mint, cSol: 0, vSol: 0, cTok: 0, vTok: 0, c: [], v: 0, solPrimeira: 0 });
    if (t.is_buy) { if (!m.c.length) { m.solPrimeira = sol; m.pxPrimeira = tok > 0 ? sol / tok : null; } m.c.push(t.timestamp); m.cSol += sol; m.cTok += tok || 0; } else { m.v++; m.vSol += sol; m.vTok += tok || 0; if (!m.primeiraVenda && m.c.length) { m.primeiraVenda = t.timestamp; m.pxVenda = tok > 0 ? sol / tok : null; } }
  }
  return Object.values(M);
}
// Maior número de compras da mesma moeda dentro de 10 min
export function rajada(ts) { let max = 0, i = 0; for (let k = 0; k < ts.length; k++) { while (ts[k] - ts[i] > 600000) i++; max = Math.max(max, k - i + 1); } return max; }
// A quantidade vem em moedas (1) ou na menor fração (1.000.000 por moeda na pump.fun)? Com a unidade certa o preço de hoje
// fica perto do que ela pagou; com a errada, um milhão de vezes longe. Sem certeza devolve null e o não vendido não é chutado
export function unidade(L, precos) {
  const rz = L.filter((m) => m.cTok > 0 && m.cSol > 0 && precos[m.mint]?.sol > 0).map((m) => precos[m.mint].sol / (m.cSol / m.cTok)); if (rz.length < 3) return null;
  const op = [1, 1e6].map((u) => [u, Math.abs(Math.log10(med(rz) / u))]).sort((a, b) => a[1] - b[1]); return op[0][1] < 2.5 ? op[0][0] : null;
}
// precos: { mint: { sol, liqSol } }, moeda sem par vale 0
// 23/12 (Kerah e Muse), prova 1 do 💎: dá para copiar a gestão dela? Refaz cada moeda só com a 1ª compra e uma venda única, na
// hora em que ela começa a vender, já com os custos. Nunca vendida vale o preço de hoje; sem preço em lugar nenhum, -100%
export const CUSTO = 3.5;
export function gestaoSimples(comp, precos, u, agora) {
  const g = [];
  for (const m of comp) {
    if (!(m.pxPrimeira > 0)) continue;
    if (m.pxVenda > 0) { g.push((m.pxVenda / m.pxPrimeira - 1) * 100 - CUSTO); continue; }
    if (m.v || !precos || agora - m.c[0] < 6 * 3600000) continue;
    const p = precos[m.mint]; if (!p) g.push(-100); else if (u) { const r = p.sol / u / m.pxPrimeira; if (r < 300) g.push((r - 1) * 100 - CUSTO); }
  }
  const s = g.sort((a, b) => b - a), md = (a) => (a.length ? r1(a.reduce((x, y) => x + y, 0) / a.length) : null);
  return { n: s.length, media: md(s), semMelhor: s.length > 1 ? md(s.slice(1)) : null, acerto: s.length ? Math.round(s.filter((x) => x > 0).length / s.length * 100) : null };
}
export function medir(tr, { agora, completo = true, precos = null, solUsd = null }) {
  const L = porMoeda(tr), dias = new Set(tr.map((t) => Math.floor((t.timestamp - 3 * 3600000) / DIA))).size, ini = tr.length ? Math.min(...tr.map((t) => t.timestamp)) : agora;
  const janela = completo ? 14 : Math.max(1, (agora - ini) / DIA), minSol = solUsd ? C.minUsd / solUsd : 0.08;
  // Vendeu mais do que comprou na janela: a sobra veio de antes ou de presente. Conta só a parte comprada
  let real = 0, pre = 0; const lucros = [], comp = L.filter((m) => m.cSol > 0);
  for (const m of L) {
    if (!(m.cTok > 0)) { if (m.vSol > 0) pre++; continue; } if (m.vTok > m.cTok * 1.02) pre++;
    if (!m.v) { m.lucro = 0; continue; }
    m.lucro = m.vSol * Math.min(1, m.cTok / m.vTok) - m.cSol * Math.min(1, m.vTok / m.cTok); real += m.lucro; lucros.push(m.lucro);
  }
  const sobras = comp.filter((m) => m.cTok > m.vTok * 1.02), u = precos ? unidade(comp, precos) : null; let aberto = null, semPreco = 0;
  if (precos && (!sobras.length || u != null || !sobras.some((m) => precos[m.mint]))) {
    aberto = 0;
    for (const m of sobras) {
      const resta = m.cTok - m.vTok, custo = m.cSol * resta / m.cTok, p = precos[m.mint]; let vale = p ? resta / (u || 1) * p.sol : 0;
      if (p && vale > custo * 300) { semPreco++; continue; } // quantidade fora de escala: não inventa lucro
      if (p?.liqSol != null) vale = Math.min(vale, p.liqSol / 2); // não dá para tirar mais do que existe na liquidez
      aberto += vale - custo;
    }
  }
  const tot = lucros.reduce((a, b) => a + b, 0), ops = comp.map((m) => m.c.length + m.v), pq = solUsd ? comp.filter((m) => m.v && m.cSol * solUsd <= C.pequenaUsd) : [];
  const hold = comp.filter((m) => m.primeiraVenda >= m.c[0]).map((m) => (m.primeiraVenda - m.c[0]) / 60000);
  return { dias, janela: r1(janela), completo, giro: dias ? r1(tr.length / dias) : 0, moedas: L.length, vendidas: lucros.length, ganhou: lucros.filter((v) => v > 0).length, pre,
    maxCompras: Math.max(0, ...comp.map((m) => m.c.length)), maxOps: Math.max(0, ...ops), rajada: Math.max(0, ...comp.filter((m) => m.c.length > C.comprasMoeda).map((m) => rajada(m.c))),
    holdMin: hold.length ? r1(med(hold)) : null, realSol: r1(real), abertoSol: aberto == null ? null : r1(aberto), nuncaVendeu: comp.filter((m) => !m.v).length, semPreco,
    usdDia: aberto == null || !solUsd ? null : Math.round((real + aberto) * solUsd / janela), pesoMelhor: tot > 0 ? +(Math.max(...lucros) / tot).toFixed(2) : null,
    pequenas: pq.length, pequenasGanhou: pq.filter((m) => m.lucro > 0).length, pequenasDobrou: pq.filter((m) => m.lucro >= m.cSol).length,
    gestao: gestaoSimples(comp, precos, u, agora),
    entradas: comp.filter((m) => m.solPrimeira >= minSol && agora - m.c[0] > 135 * 60000).sort((a, b) => b.c[0] - a.c[0]).slice(0, C.entradas).map((m) => [m.mint, m.c[0]]) };
}
// Quanto das entradas dela morreu em 1 h (mesma régua do "Quem compra lixo"). velasDe(mint, hora) devolve velas de 1 min em segundos
export async function medirLixo(entradas, velasDe, agora = Date.now()) {
  let n = 0, ruim = 0, erros = 0;
  for (const [mint, at] of entradas) { const v = await velasDe(mint, at).catch(() => null); if (!v?.length) { if (++erros >= 6 && !n) break; continue; } const r = classificar(v, at, agora, true); if (r) { n++; if (r !== 'ok') ruim++; } }
  return { n, de: entradas.length, pct: n ? Math.round(ruim / n * 100) : null };
}
const t1 = (v) => String(v).replace('.', ',');
// Devolve o que reprova (nao) e o que falta ou preocupa (obs)
export function avaliar(m, { lixo = null } = {}) {
  const nao = [], obs = []; if (!m) return { nao, obs: ['falta medir com os seus critérios'] };
  if (m.maxOps > C.operacoesRobo) nao.push(`robô: ${m.maxOps} operações na mesma moeda`);
  else if (m.maxCompras > C.comprasMoeda && m.rajada >= C.rajada) nao.push(`robô: ${m.rajada} compras da mesma moeda em 10 min`);
  if (m.giro > C.giroRobo) nao.push(`gira demais: ${t1(m.giro)} operações por dia`); else if (m.giro > C.giroMax) obs.push(`gira muito: ${t1(m.giro)} operações por dia (máximo ${C.giroMax})`);
  if (m.holdMin != null && m.holdMin < C.holdMin) nao.push(`rápida demais: segura ${m.holdMin < 1 ? 'menos de 1 min' : `${t1(m.holdMin)} min`}`);
  else if (m.holdMin == null) obs.push('falta medir quanto tempo ela segura');
  if (m.usdDia != null && m.usdDia <= 0) nao.push(m.realSol > 0 ? `perde quando conta o que não vendeu (${m.nuncaVendeu} moedas paradas)` : 'perdeu nos últimos 14 dias');
  else if (m.usdDia == null) (m.realSol <= 0 ? nao : obs).push(m.realSol <= 0 ? 'perdeu nos últimos 14 dias' : 'falta medir o que ela ainda não vendeu');
  else if (m.usdDia < C.usdDiaMin) obs.push(`rende US$ ${m.usdDia} por dia (mínimo ${C.usdDiaMin})`);
  if (m.semPreco) obs.push(`${m.semPreco} ${m.semPreco === 1 ? 'moeda parada' : 'moedas paradas'} sem preço confiável`);
  if (m.pesoMelhor >= C.tiroUnico) nao.push('o lucro veio de uma moeda só'); else if (m.pesoMelhor > C.tiroForte) obs.push(`${Math.round(m.pesoMelhor * 100)}% do lucro veio de uma moeda`);
  if (lixo?.pct != null && lixo.n >= C.lixoMinN && lixo.pct > C.lixoMax) nao.push(`compra lixo: ${lixo.pct}% das moedas morreram em 1 h`);
  else if (!(lixo?.n >= C.lixoMinN)) obs.push(lixo?.n ? `falta medir seletividade (só ${lixo.n} moedas com gráfico)` : 'falta medir seletividade');
  if (m.completo && m.dias < C.diasMin) obs.push(`operou em ${m.dias} dos últimos 14 dias (mínimo ${C.diasMin})`);
  if (!m.completo && m.giro <= C.giroMax) obs.push('histórico de 14 dias lido só em parte');
  if (m.vendidas < C.moedasMin) obs.push(`só ${m.vendidas} moedas vendidas para julgar`);
  return { nao, obs };
}

// Preço de hoje das moedas (DexScreener, 30 por consulta, não gasta a cota do Dexploit). null = não respondeu
export async function precosDe(mints, solUsd) {
  const P = {};
  for (let i = 0; i < mints.length; i += 30) {
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`, { signal: AbortSignal.timeout(12000) }).catch(() => null); if (!r?.ok) return null;
    for (const p of (await r.json().catch(() => null)) || []) { const m = p.baseToken?.address, usd = Number(p.priceUsd), liq = Number(p.liquidity?.usd) || 0; if (!m || !(usd > 0) || P[m]?.liq >= liq) continue; P[m] = { sol: usd / solUsd, liq, liqSol: p.liquidity ? liq / solUsd : null, pool: p.pairAddress }; }
  }
  return P;
}
// Velas de 1 min das 2 h depois da entrada: Jupiter e, se faltar, GeckoTerminal
export const velasDaEntrada = (precos = {}, pausa = 350) => async (mint, at) => {
  const fim = at + 130 * 60000; await new Promise((r) => setTimeout(r, pausa)); const ok = (l) => l.filter((c) => c.every(Number.isFinite) && c[4] > 0 && c[0] * 1000 <= fim).sort((a, b) => a[0] - b[0]);
  try { const r = await fetch(`https://datapi.jup.ag/v2/charts/${mint}?interval=1_MINUTE&to=${fim}&candles=150&type=price&quote=usd`, { signal: AbortSignal.timeout(10000) }); if (r.ok) { const v = ok(((await r.json())?.candles || []).map((c) => [c.time, +c.open, +c.high, +c.low, +c.close])); if (v.some((c) => c[0] * 1000 + 60000 > at)) return v; } } catch { /* tenta o outro */ }
  const pool = precos?.[mint]?.pool; if (!pool) return null;
  const r = await fetch(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=150&before_timestamp=${Math.floor(fim / 1000)}&currency=usd`, { signal: AbortSignal.timeout(10000) }); if (!r.ok) return null;
  return ok(((await r.json())?.data?.attributes?.ohlcv_list || []).map((c) => c.slice(0, 5).map(Number)));
};
