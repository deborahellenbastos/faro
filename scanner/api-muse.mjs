// 07/12 22:45 (pedido da Kerah): API SÓ DE LEITURA para a Muse (outra IA) acompanhar o Faro.
// Entra pelo painel (infra/painel.mjs) em /api/v1/..., com chave (header X-API-Key ou Authorization: Bearer).
// - Só GET. Não compra, não vende, não muda nada.
// - Lê o retrato que o robô grava a cada rodada (api-snapshot.json, já sem segredos: scanner/dados-ia.mjs).
//   Não chama o código de compra e venda nem a carteira.
// - A chave nunca fica guardada: o config.json só tem o SHA-256 dela (api.chaveSha256), que não serve para entrar.
// - Limite: 60 consultas por minuto por endereço.
// Especificação pedida: Faro_API_Muse_Especificacao.md (07/12/2026)
import { ROBUSTA_MIN } from './sim-vida.mjs';
import { readFile, stat } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ARQ = path.join(DIR, 'api-snapshot.json');
const CONFIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'config.json');
const LIMITE_POR_MIN = 60;

// ---------- utilidades ----------
const sp = (ms) => (ms ? new Date(ms - 3 * 3600000).toISOString().replace(/\.\d+Z$/, '-03:00') : null);
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : null);

let cacheSnap = { mtime: 0, dados: null };
export async function lerSnapshot(arq = ARQ) {
  try {
    const st = await stat(arq);
    if (st.mtimeMs !== cacheSnap.mtime) cacheSnap = { mtime: st.mtimeMs, dados: JSON.parse(await readFile(arq, 'utf8')) };
  } catch { /* fica com o último bom */ }
  return cacheSnap.dados;
}
let cacheCfg = { at: 0, hash: null };
async function hashDaChave() {
  if (Date.now() - cacheCfg.at < 60000) return cacheCfg.hash;
  try { cacheCfg = { at: Date.now(), hash: JSON.parse(await readFile(CONFIG, 'utf8')).api?.chaveSha256 || null }; } catch { cacheCfg = { at: Date.now(), hash: null }; }
  return cacheCfg.hash;
}
export function chaveConfere(chave, hashHex) {
  if (!chave || !hashHex || !/^[a-f0-9]{64}$/i.test(hashHex)) return false;
  const a = createHash('sha256').update(String(chave)).digest(), b = Buffer.from(hashHex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
const janelas = new Map();
function dentroDoLimite(ip) {
  const agora = Date.now(), j = janelas.get(ip);
  if (!j || agora - j.ini >= 60000) { janelas.set(ip, { ini: agora, n: 1 }); if (janelas.size > 5000) janelas.clear(); return true; }
  j.n++; return j.n <= LIMITE_POR_MIN;
}

// ---------- formatos ----------
function compradaPor(t) {
  const por = new Map();
  for (const e of t.seguidaEv || []) {
    const k = e.carteira || e.apelido; const x = por.get(k) || { carteira: e.carteira || null, apelido: e.apelido || null, compras: 0, vendas: 0, sol_comprado: 0, sol_vendido: 0, primeira_compra_em: null, primeira_venda_em: null, _c: null, _v: null };
    if (e.tipo === 'compra') { x.compras++; x.sol_comprado += e.sol || 0; if (!x._c || e.at < x._c) x._c = e.at; }
    else if (e.tipo === 'venda') { x.vendas++; x.sol_vendido += e.sol || 0; if (x._c && (!x._v || e.at < x._v) && e.at >= x._c) x._v = e.at; }
    por.set(k, x);
  }
  return [...por.values()].map(({ _c, _v, ...x }) => ({ ...x, sol_comprado: r2(x.sol_comprado), sol_vendido: r2(x.sol_vendido), primeira_compra_em: sp(_c), primeira_venda_em: sp(_v), hold_seg: _c && _v ? Math.round((_v - _c) / 1000) : null }));
}
export function moeda(t, snap, completo = false) {
  if (!t) return null;
  const rug = t.rug || {}, agora = Date.now();
  const nasc = t.pairCreatedAt || null;
  const badDevs = snap?.estado?.badDevs || {};
  const devCheck = (t.checks || []).find((c) => c.id === 'dev');
  const listaNegra = (t.checks || []).some((c) => c.id === 'lista-negra' && c.ok === false) || /lista negra|golpe anterior/i.test((t.reasons || []).join(' '));
  const base = {
    mint: t.mint, simbolo: t.symbol || null, nome: t.name || null,
    nascimento_em: sp(nasc), idade_min: nasc ? Math.round((agora - nasc) / 60000) : null,
    fonte: t.source || null, so_jupiter: !!t.soJupiter,
    preco_usd: num(t.priceUsd), market_cap_usd: num(t.mcapUsd), liquidez_usd: num(t.liquidityUsd),
    volume_1h_usd: num(t.volumeH1), compras_pct_1h: r2(t.buyRatioH1), variacao_1h_pct: r2(t.priceChangeH1),
    organic_score: num(t.jup?.organic),
    status_radar: t.status || null, nota_radar_0_100: num(t.score),
    aprovada_em: sp(t.approvedAt), reprovada_em: sp(t.rejectedAt), motivos: t.reasons || [],
    na_carteira_do_robo: !!t.held,
  };
  if (!completo) return base;
  return {
    ...base,
    nota_partes: (t.scoreParts || []).map((p) => ({ parte: p.label, pontos: p.pts, maximo: p.max, porque: p.why })),
    checagens: (t.checks || []).map((c) => ({ id: c.id, nome: c.label, ok: c.ok, detalhe: c.detail })),
    seguranca: {
      mint_revogado: rug.mintAuthority === undefined ? null : rug.mintAuthority == null,
      freeze_revogado: rug.freezeAuthority === undefined ? null : rug.freezeAuthority == null,
      liquidez_travada_pct: num(rug.lpLockedPct), rugcheck_risco: num(rug.scoreNormalised),
      alertas_graves: (rug.dangerRisks || []).map((x) => x.name), avisos: (rug.warnRisks || []).map((x) => x.name),
      taxa_oculta_pct: num(rug.transferFeePct), rugada: rug.rugged ?? null, checagem_propria: !!rug.proprio,
      alertas_depois_da_aprovacao: (t.safety?.alerts || []).map((a) => ({ nivel: a.level, texto: a.msg })),
    },
    holders_total: num(rug.totalHolders), top10_pct: r2(rug.top10Pct), maior_holder_pct: r2(rug.maxHolderPct), insiders_qtd: num(rug.insiders),
    carteiras_gemeas: num(rug.gemeas), carteiras_clonadas: num(rug.clones), bundle_carteiras: num(rug.twinCount),
    dev_endereco: rug.creator || null, dev_pct: r2(rug.devPct), dev_moedas_anteriores_qtd: num(rug.devPreviousTokens),
    dev_maior_mcap_anterior_usd: num(rug.devPrevMaxMc),
    dev_moedas_mortas_abaixo_30k: rug.devPreviousTokens > 0 && rug.devPrevMaxMc != null ? rug.devPrevMaxMc < 30000 : null,
    dev_ja_em_golpe: !!(rug.creator && badDevs[rug.creator]) || listaNegra,
    dev_limpo: devCheck ? devCheck.ok : null,
    raio_x: t.raiox ? { nota: num(t.raiox.nota), bundle: !!t.raiox.bundle, robos_pct: r2(t.raiox.bots), carteiras_novas_pct: r2(t.raiox.novas), top_pct: r2(t.raiox.top), motivos: (t.raiox.motivos || []).map((m) => m.txt) } : null,
    volume_de_robo: t.roboVol?.msg || null,
    redes: (t.links || []).map((l) => l.url),
    comprada_por: compradaPor(t),
    posicao: t.position ? {
      entrada_usd_medio: num(t.position.avgPriceUsd), custo_aberto_usd: r2(t.position.costOpenUsd), resultado_aberto_usd: r2(t.position.openPnlUsd),
      resultado_aberto_pct: r2(t.position.openPnlPct), resultado_total_usd: r2(t.position.pnlUsd), resultado_total_pct: r2(t.position.pnlPct),
      compras: t.position.buys, vendas: t.position.sells, primeira_compra_em: sp(t.position.firstBuyAt),
    } : null,
  };
}

// ---------- rotas ----------
function rotas(snap, url) {
  const est = snap.estado || {}, toks = snap.tokens || {}, sv = est.simVida || {};
  const limite = Math.max(1, Math.min(500, Number(url.searchParams.get('limite')) || 50));
  const desde = (() => { const d = url.searchParams.get('desde'); if (!d) return null; const ms = Date.parse(/T/.test(d) ? d : `${d}T00:00:00-03:00`); return Number.isFinite(ms) ? ms : null; })();
  const lista = Object.values(toks);
  const porStatus = lista.reduce((a, t) => ((a[t.status || '?'] = (a[t.status || '?'] || 0) + 1), a), {});
  return {
    '/health': () => {
      const at = est.lastRun?.at || est.updatedAt || Date.parse(snap.geradoEm);
      return { robo_ativo: Date.now() - at < 8 * 60000, ultima_rodada_em: sp(at), duracao_rodada_seg: est.lastRun?.durationMs ? Math.round(est.lastRun.durationMs / 1000) : null, retrato_de: sp(Date.parse(snap.geradoEm)) };
    },
    '/resumo': () => {
      const abertas = lista.filter((t) => t.held);
      const w = est.wallet || {};
      return {
        carteira_robo: w.address || null, saldo_sol: num(w.solBalance),
        posicoes_abertas: abertas.length,
        resultado_aberto_usd: r2(abertas.reduce((a, t) => a + (t.position?.openPnlUsd || 0), 0)),
        contagem_status: porStatus, aprovadas_24h: lista.filter((t) => t.approvedAt > Date.now() - 86400000).length,
        compra_automatica: { compras: (snap.compraAutomatica?.compras || []).length, trava: snap.compraAutomatica?.trava || null },
        ultima_rodada: est.lastRun ? { em: sp(est.lastRun.at), candidatas: est.lastRun.candidates, analisadas: est.lastRun.analyzed } : null,
      };
    },
    '/radar': () => {
      const desdeMs = desde || Date.now() - 86400000;
      return lista.filter((t) => t.approvedAt >= desdeMs).sort((a, b) => b.approvedAt - a.approvedAt).slice(0, limite)
        .map((t) => ({ ...moeda(t, snap), variacao_desde_aprovacao_pct: t.approvedPx > 0 && t.priceUsd > 0 ? r2((t.priceUsd / t.approvedPx - 1) * 100) : null }));
    },
    '/simulacao': () => ({
      moedas: sv.moedas, com_grafico: sv.comGrafico, com_1h_ou_mais: sv.fechadas, encerradas: sv.encerradas,
      saidas: sv.saidas, filtros: sv.filtros, entradas: sv.entradas,
      ranking: (sv.ranking || []).slice(0, limite).map((x) => ({ quem: x.quem, filtro: x.f, entrada: x.e, saida: x.s, n: x.n, acerto_pct: x.acerto, soma_pct: x.soma, mediana_pct: x.mediana, soma_sem_melhor: x.semTop1, soma_1a_metade: x.h1, soma_2a_metade: x.h2, usd_com_1: x.usd1, usd_com_3: x.usd3, usd_com_5: x.usd5 })),
      radar_ate_o_topo: sv.radarTopo?.resumo || null,
    }),
    '/simulacao/carteiras': () => {
      const tc = new Map((sv.topoCarteiras || []).map((x) => [x.quem, x]));
      return (sv.porCarteira || []).filter(Boolean).map((b) => { const x = tc.get(b.quem) || {};
        return { carteira: b.quem, melhor_entrada: b.e, melhor_saida: b.s, n: b.n, acerto_pct: b.acerto, usd_com_3: b.usd3, soma_sem_melhor: b.semTop1, soma_1a_metade: b.h1, soma_2a_metade: b.h2,
          robusta: b.n >= ROBUSTA_MIN && b.semTop1 > 0 && b.h1 > 0 && b.h2 > 0,
          moedas_simuladas: x.n ?? null, topo_mediano_pct: x.mediana ?? null, min_ate_topo_mediano: x.minTopoMed ?? null, nunca_subiu_pct: x.nunca ?? null,
          chegou_20_pct: x.faixas?.['20'] ?? null, chegou_50_pct: x.faixas?.['50'] ?? null, chegou_100_pct: x.faixas?.['100'] ?? null }; });
    },
    '/carteiras': () => Object.entries(est.seguir || {}).map(([end, w]) => {
      const evs = (est.seguirLog || []).filter((e) => e.carteira === end);
      return { endereco: end, apelido: w.apelido || null, ultima_leitura_em: sp(w.at), compras_registradas: evs.filter((e) => e.tipo === 'compra').length, vendas_registradas: evs.filter((e) => e.tipo === 'venda').length,
        ultimas: evs.slice(0, 10).map((e) => ({ tipo: e.tipo, simbolo: e.symbol, mint: e.mint, sol: r2(e.sol), em: sp(e.at), resultado_pct: e.resultadoPct ?? null })) };
    }),
    '/candidatas': () => (sv.candidatas || []).map((c) => {
      const hold = c.holdMedSeg, n = c.copiaN || 0, soma = c.copiaSoma ?? null;
      const recomendacao = n >= 10 && soma > 0 && hold >= 60 ? 'seguir' : soma > 0 && (hold == null || hold >= 60) ? 'observar' : 'descartar';
      return { endereco: c.endereco, segue: !!c.segue, moedas: c.moedas, lucro_proprio_usd: c.lucroUsd, acerto_proprio_pct: c.acerto, investido_usd: c.investidoUsd,
        copia_n: n, copia_soma_pct: soma, hold_med_seg: hold, compra_fundo_qtd: c.fundos, ultima_compra_em: sp(c.ultimaAt), recomendacao };
    }).sort((a, b) => (b.copia_soma_pct ?? -1e9) - (a.copia_soma_pct ?? -1e9) || b.copia_n - a.copia_n),
    '/posicoes': () => {
      const abertas = lista.filter((t) => t.held).map((t) => moeda(t, snap, true)).map((m) => ({ mint: m.mint, simbolo: m.simbolo, preco_usd: m.preco_usd, ...m.posicao }));
      const vend = snap.vigia?.sold || {};
      const auto = (snap.compraAutomatica?.compras || []).filter((c) => !desde || c.at >= desde).slice(-limite).reverse()
        .map((c) => ({ mint: c.mint, simbolo: c.symbol || toks[c.mint]?.symbol || null, comprada_em: sp(c.at), usd: c.usd ?? null, carteira_copiada: c.apelido || c.carteira || null, teste: c.teste ?? null, ok: c.ok ?? null,
          venda: vend[c.mint] ? { em: sp(vend[c.mint].at), motivo: vend[c.mint].why || null, sol_recebido: r2(vend[c.mint].outSol) } : null }));
      const ops = (est.wallet?.ops || []).filter((o) => !desde || o.at >= desde).slice(-limite).reverse()
        .map((o) => ({ mint: o.mint, simbolo: toks[o.mint]?.symbol || null, tipo: o.tokens > 0 ? 'compra' : 'venda', sol: r2(o.sol), em: sp(o.at), assinatura: o.sig || null }));
      return { abertas, compras_automaticas: auto, operacoes_da_carteira: ops };
    },
    '/blacklist': () => ({ devs: est.badDevs || {}, listas: est.listasNegras || {}, golpistas: snap.listaNegra || null }),
    '/config': () => snap.config || null,
  };
}

// res/json vêm do painel. Devolve true se a rota era da API
export async function rotaApi(req, res, url, json) {
  const rota = url.pathname.replace(/^\/api\/v1/, '').replace(/\/+$/, '') || '/';
  const erro = (st, codigo, extra = {}) => json(res, st, { ok: false, erro: codigo, gerado_em: sp(Date.now()), ...extra });
  if (req.method !== 'GET') return erro(405, 'so_leitura');
  const ip = String(req.headers['cf-connecting-ip'] || req.socket?.remoteAddress || '?');
  if (!dentroDoLimite(ip)) return erro(429, 'limite_60_por_minuto');
  const chave = String(req.headers['x-api-key'] || '').trim() || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!chaveConfere(chave, await hashDaChave())) return erro(401, 'chave_invalida');
  const snap = await lerSnapshot();
  if (!snap) return erro(503, 'sem_dados_ainda');
  const R = rotas(snap, url);
  let dados;
  try {
    if (R[rota]) dados = R[rota]();
    else if (/^\/(radar|moedas)\/[1-9A-HJ-NP-Za-km-z]{32,48}$/.test(rota)) {
      const mint = rota.split('/')[2]; const t = snap.tokens?.[mint];
      if (!t) return erro(404, 'moeda_nao_encontrada', { dica: 'Só moedas das últimas 48 h, aprovadas ou na carteira' });
      dados = moeda(t, snap, true);
    } else return erro(404, 'rota_desconhecida', { rotas: ['/health', '/resumo', '/radar', '/radar/{mint}', '/moedas/{mint}', '/simulacao', '/simulacao/carteiras', '/carteiras', '/candidatas', '/posicoes', '/blacklist', '/config'] });
  } catch (e) { return erro(500, 'falha_interna', { detalhe: e.message }); }
  return json(res, 200, { ok: true, gerado_em: sp(Date.now()), dados_de: sp(Date.parse(snap.geradoEm)), dados });
}
