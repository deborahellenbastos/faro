// 23/12 (Kerah, no lugar das vigias da Muse): avisa quando carteiras escolhidas compram. SÓ AVISO: lista separada das
// seguidas, não entra na compra automática, na força, na simulação nem nos sinais. Dois tipos (config "vigias"):
//  primeira = a 1ª compra de cada carteira em cada moeda (ECHO / MiaoMiao)
//  juntas   = min carteiras ou mais na mesma moeda em janelaMin minutos (cluster BANTHROPIC)
// 29/12 (Kerah, lista boa, scanner/bons.mjs): de:"pes" = as carteiras são os pés-quentes do momento e as compras vêm do ao vivo (já lidas, sem dev
// da lista negra); confirmaMin = só avisa se, esse tempo depois, a moeda ainda vale mais que na entrada delas e tem liquidez (de 26 a 29/12
// eram 60 entradas de 2+ por dia, e quase todas morriam na 1ª hora). de:"devs" = moeda nova de dev bom (nascimentos.json, m.devBom)
// Cada aviso é medido por 24 h no DexScreener (pico, 1 h depois, 24 h depois), para saber qual vigia presta.
// Leitura pelo RPC público, espaçada. Estado em vigias.json (pasta de dados); o painel lê docs/vigias.json (fora do git)
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { assinaturasNovas, parseOps } from './api.mjs';
import { checarMoeda, nasceuMortaHist } from './bloqueio.mjs';
import { avisar as push } from './push.mjs';
import { listaBoa } from './bons.mjs';

const EU = fileURLToPath(import.meta.url), RAIZ = path.join(path.dirname(EU), '..');
const DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro';
const SAIDA = () => process.env.FARO_VIGIAS || path.join(RAIZ, 'docs', 'vigias.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), MIN = 60000, HORA = 3600000;
const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [vigias] ${s}`);
const curto = (w) => `${w.slice(0, 4)}...${w.slice(-4)}`;
const FORA = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
export const VELHA = 15 * MIN, GUARDA = 7 * 86400000, MAX_TX = 8; // compra lida com mais de 15 min não vira aviso (ex.: depois de uma queda)

const RPCS = ['https://solana-rpc.publicnode.com', process.env.SOLANA_RPC_URL, 'https://api.mainnet-beta.solana.com'].filter(Boolean); /* 02/01 00:12: terceira opção; com o RPC do robô no limite (429), o BANTHROPIC ficou sem leitura */ let vez = 0, versao = 1;
async function rpc(method, params) {
  let erro; const base = vez;
  for (let k = 0; k < RPCS.length; k++) {
    try {
      const r = await fetch(RPCS[(base + k) % RPCS.length], { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) });
      if (r.status === 429 || r.status === 403) throw new Error(String(r.status));
      const j = await r.json(); if (j.error) { const v = /version \((\d+)\)/i.exec(j.error.message || ''); if (v && Number(v[1]) > versao) { versao = Number(v[1]); return rpc(method, [params[0], { ...params[1], maxSupportedTransactionVersion: versao }]); } throw new Error(j.error.message || 'erro no RPC'); }
      return j.result;
    } catch (e) { erro = e; if (!/not found/i.test(e.message)) vez = (base + k + 1) % RPCS.length; }
  }
  throw erro;
}
export async function mercado(mints) {
  const P = {};
  for (let i = 0; i < mints.length; i += 30) try {
    const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`, { signal: AbortSignal.timeout(10000) }); if (!r.ok) continue;
    for (const p of (await r.json()) || []) { const m = p.baseToken?.address, liq = p.liquidity?.usd || 0; if (!m || P[m]?.liq > liq) continue; P[m] = { sym: p.baseToken.symbol, px: Number(p.priceUsd) || null, mcap: Math.round(p.marketCap || p.fdv || 0) || null, liq, criada: p.pairCreatedAt || null, c5: Number(p.txns?.m5?.buys) || 0, v5: Number(p.txns?.m5?.sells) || 0 }; }
  } catch { /* tenta na próxima volta */ }
  return P;
}
// Compras novas de uma carteira. O marcador só anda até a última transação lida: falha não perde compra (3 tentativas)
async function comprasDe(w, E, agora, chamar) {
  const c = (E.lidas[w.endereco] ||= {}), out = [];
  const { sigs, topo } = await assinaturasNovas(chamar, w.endereco, c.sig, { limit: 40, desde: agora - VELHA });
  if (!c.sig) { c.sig = topo?.signature || null; c.at = agora; return out; } // primeira leitura: só marca de onde começar
  c.at = agora; if (!sigs.length) { if (topo) c.sig = topo.signature; return out; }
  const boas = sigs.filter((s) => !s.err); if (!boas.length) { c.sig = sigs[0].signature; return out; }
  if (boas.length > MAX_TX) c.sig = boas[MAX_TX].signature;
  for (const s of boas.slice(0, MAX_TX).reverse()) {
    if (s.blockTime && agora - s.blockTime * 1000 > VELHA) { c.sig = s.signature; continue; }
    const tx = await chamar('getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: versao, commitment: 'confirmed' }]).catch(() => null);
    if (!tx) { c.falhas = (c.falhas || 0) + 1; if (c.falhas < 3) break; }
    c.falhas = 0; c.sig = s.signature; await sleep(E.pausa ?? 150); if (!tx || tx.meta?.err) continue;
    for (const o of parseOps(tx, w.endereco, s.signature)) if (o.tokens > 0 && !FORA.has(o.mint) && (o.sol < 0 || o.stable < 0)) out.push({ w: w.endereco, nome: w.nome, mint: o.mint, sol: +Math.max(0, -o.sol).toFixed(3), usd: o.stable < 0 ? -o.stable : null, at: o.at || agora });
  }
  return out;
}
// Decide quais compras viram aviso. Puro, para dar para testar
export function decidir(g, E, compras, agora) {
  const S = (E.grupos[g.id] ||= { vistos: {}, moedas: {} }), out = [];
  for (const c of [...compras].sort((a, b) => a.at - b.at)) {
    if (c.usd == null ? c.sol < (g.minSol ?? 0.05) : c.usd < 3) continue; // poeira: a ApRn faz dezenas de compras de 0,01 SOL
    if (g.regra === 'primeira') { const k = `${c.w}:${c.mint}`; if (S.vistos[k]) continue; S.vistos[k] = agora; if (agora - c.at <= VELHA) out.push({ mint: c.mint, at: c.at, quem: [c] }); continue; }
    const m = (S.moedas[c.mint] ||= { c: {} }); if (!m.c[c.w]) m.c[c.w] = c; if (c.at - m.c[c.w].at > g.janelaMin * MIN) m.c[c.w] = c; m.ult = Math.max(m.ult || 0, c.at);
    const q = Object.values(m.c).filter((x) => m.ult - x.at <= g.janelaMin * MIN); if (m.avisou || q.length < g.min) continue;
    m.avisou = agora; if (agora - c.at <= VELHA) out.push({ mint: c.mint, at: c.at, quem: q });
  }
  for (const [k, at] of Object.entries(S.vistos)) if (agora - at > 30 * 86400000) delete S.vistos[k];
  for (const [k, m] of Object.entries(S.moedas)) if (agora - m.ult > GUARDA) delete S.moedas[k];
  return out;
}
export function acompanhar(a, p, agora) {
  if (a.fim) return; const min = (agora - a.at) / MIN;
  if (p?.px > 0 && a.px > 0) { const g = +((p.px / a.px - 1) * 100).toFixed(1); a.agora = g; if (g > (a.pico ?? 0)) { a.pico = g; a.picoMin = Math.round(min); } if (min <= 15 && !(a.pior < g)) a.pior = g; a.sumiu = 0; }
  else a.sumiu = (a.sumiu || 0) + 1;
  if (a.h1 == null && min >= 60) a.h1 = a.sumiu > 5 ? -100 : a.agora ?? null;
  if (min >= 1440) { a.h24 = a.sumiu > 5 ? -100 : a.agora ?? null; a.fim = agora; }
}
// 23/12 (Kerah: "analise essas que vão entrar sem dev, se foram boas ou ruins, para ver se vale esperar"). O aviso sai na hora
// e o dev continua sendo procurado por 1 h. Guarda quanto demorou, o que se descobriu e onde o preço já estava (devPct)
export async function procurarDev(E, agora, checar, max = 5) {
  let n = 0;
  for (const a of E.avisos || []) {
    if (!a.semDev || a.dev || n >= max) continue; const min = (agora - a.at) / MIN;
    if (min > 60) { a.dev = 'nunca'; continue; }
    if (agora - (a.devLido || a.at) < (min < 10 ? 1 : 5) * MIN) continue; a.devLido = agora; n++;
    const r = await checar({ mint: a.mint, symbol: a.sym, funil: 'Vigia (dev depois do aviso)', log: () => {}, resolver: true, blockchain: min >= 2 }).catch(() => null);
    if (r?.estado !== 'ok' && r?.estado !== 'bloqueada') continue;
    // dev que só entrou na lista porque ESTA moeda morreu não contava na hora do aviso
    const porEsta = r.estado === 'bloqueada' && String(r.motivo || '').includes(`(${a.sym})`);
    a.dev = r.estado === 'ok' || porEsta ? 'ok' : 'negra'; a.devMin = Math.max(1, Math.round(min)); a.devPct = a.agora ?? null;
  }
  return n > 0;
}
const mediana = (v) => { const s = v.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
export const MIN_TURMA = 20;
export function compararDev(g, avisos) {
  if (!g.barraDev) return null;
  const L = avisos.filter((a) => a.g === g.id && a.px && a.h1 != null), turma = (l) => ({ n: l.length, pico: mediana(l.map((a) => a.pico ?? 0)), h1: mediana(l.map((a) => a.h1)), lucro: l.length ? Math.round(l.filter((a) => a.h1 > 0).length / l.length * 100) : null });
  const sem = L.filter((a) => a.semDev), com = L.filter((a) => !a.semDev), S = turma(sem), A = turma(com);
  // esperar = comprar só quando o dev foi achado e estava limpo, no preço daquele minuto
  const esp = sem.filter((a) => a.dev === 'ok' && a.devMin < 60 && a.devPct > -99).map((a) => +(((1 + a.h1 / 100) / (1 + a.devPct / 100) - 1) * 100).toFixed(1));
  const E = { n: esp.length, h1: mediana(esp), lucro: esp.length ? Math.round(esp.filter((x) => x > 0).length / esp.length * 100) : null, min: mediana(sem.filter((a) => a.dev === 'ok').map((a) => a.devMin)) };
  const negra = sem.filter((a) => a.dev === 'negra').length, nunca = sem.filter((a) => a.dev === 'nunca').length; let v = 'cedo';
  if (S.n >= MIN_TURMA && E.n >= MIN_TURMA) v = E.h1 > S.h1 + 5 ? 'esperar' : S.h1 > E.h1 + 5 ? 'na hora' : 'igual';
  return { com: A, sem: S, esperar: E, negra, nunca, v };
}
export function resumo(g, avisos) {
  const L = avisos.filter((a) => a.g === g.id && a.px), md = (v) => { const s = v.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; }, H = L.filter((a) => a.h1 != null);
  return { id: g.id, nome: g.nome, de: g.de, regra: g.de === 'devs' ? 'moeda nova de dev bom' : g.regra === 'primeira' ? '1ª compra em cada moeda' : `${g.min} ou mais juntas em ${g.janelaMin} min${g.confirmaMin ? `, e a moeda subindo ${svHora(g.confirmaMin)} depois` : ''}`, carteiras: g.carteiras?.length ?? g.n ?? 0, n: L.length, medidos: H.length, pico: md(H.map((a) => a.pico ?? 0)), picoMin: md(H.map((a) => a.picoMin ?? 0)), h1: md(H.map((a) => a.h1)), noLucro1h: H.length ? Math.round(H.filter((a) => a.h1 > 0).length / H.length * 100) : null };
}
const svHora = (m) => (m % 60 ? `${m} min` : `${m / 60} h`);
export function texto(g, a, p, agora) {
  const id = p?.criada ? Math.round((agora - p.criada) / MIN) : null, idade = id == null ? '' : id < 60 ? `, ${id} min de vida` : `, ${Math.round(id / 60)} h de vida`;
  const quem = g.de === 'devs' ? `Dev bom lançou: já fez ${a.quem[0].dev?.total} moedas e ${a.quem[0].dev?.vivas} seguem vivas` : g.de === 'pes' ? `${a.quem.length} pés-quentes entraram${g.confirmaMin ? ` e ela segue subindo ${svHora(g.confirmaMin)} depois` : ''}` : g.regra === 'primeira' ? `${a.quem[0].nome} comprou ${a.quem[0].usd ? `US$ ${Math.round(a.quem[0].usd)}` : `${String(a.quem[0].sol).replace('.', ',')} SOL`}` : `${a.quem.length} carteiras do grupo em ${g.janelaMin} min`;
  return `${quem}${p?.mcap ? `, market cap US$ ${(p.mcap / 1000).toFixed(1).replace('.', ',')} mil` : ''}${idade}${a.negra ? '. DEV NA LISTA NEGRA' : a.semDev ? '. Dev não conferido' : ''}. Só aviso, não é para copiar.`;
}
const lerArq = async (n) => { try { return JSON.parse(await readFile(path.join(process.env.FARO_PUSH_DIR || DIR(), n), 'utf8')); } catch { return null; } };
// Compras da lista boa: { falhou } quando o laço que alimenta está parado há mais de 5 min
export async function comprasBoas(g, agora, { boa = listaBoa(agora), arq = lerArq } = {}) {
  if (g.de === 'pes') { const j = await arq('ao-vivo.json'), c = (j?.compras || []).filter((x) => boa.pes.has(x.carteira) && agora - x.at <= VELHA); return { n: boa.pes.size, falhou: !j, compras: c.map((x) => ({ w: x.carteira, nome: x.carteira.slice(0, 4), mint: x.mint, sol: x.sol, usd: null, at: x.at })) }; }
  const j = await arq('nascimentos.json'); return { n: boa.devs.size, falhou: !j || agora - (j.at || 0) > 5 * MIN, compras: (j?.moedas || []).filter((m) => m.devBom && agora - m.criada <= VELHA).map((m) => ({ w: m.criador, nome: 'Dev bom', mint: m.mint, sol: 1, usd: null, at: m.criada, dev: m.devBom })) };
}
async function gravar(a, j) { await mkdir(path.dirname(a), { recursive: true }); const t = `${a}.${process.pid}.tmp`; await writeFile(t, JSON.stringify(j)); await rename(t, a); }
// 24/12 (Kerah): grupo com medir=true só anota a 1ª compra de cada moeda em E.medir, para a pista da simulação (sim-vida.mjs).
// Não avisa, não aparece no painel das vigias, não é seguida. Mesmos filtros que valiam quando a carteira era seguida: dev
// conferido e limpo (espera até 30 min) e, em moeda com mais de 65 min, sem ter despencado no lançamento
export async function medirSo(g, E, compras, agora, { precos, checar, historico = nasceuMortaHist }) {
  const S = (E.grupos[g.id] ||= { vistos: {}, moedas: {} }), M = ((E.medir ||= {})[g.id] ||= []), fila = S.espera || []; S.espera = [];
  for (const [k, at] of Object.entries(S.vistos)) if (agora - at > 30 * 86400000) delete S.vistos[k];
  for (const c of [...compras].sort((a, b) => a.at - b.at)) { if (S.vistos[c.mint] || !/pump$/.test(c.mint)) continue; S.vistos[c.mint] = agora; fila.push(c); }
  const P = fila.length ? await precos([...new Set(fila.map((c) => c.mint))]) : {};
  for (const c of fila) {
    if (agora - c.at > 30 * MIN) continue; const p = P[c.mint];
    const r = await checar({ mint: c.mint, symbol: p?.sym || null, funil: g.nome, log: () => {}, resolver: true, blockchain: true }).catch(() => null);
    if (r?.estado === 'bloqueada') continue; if (r?.estado !== 'ok') { S.espera.push(c); continue; }
    if (p?.criada && agora - p.criada >= 65 * MIN && (await historico(c.mint, { criada: p.criada }).catch(() => null))?.morta) continue;
    M.push({ w: c.w, mint: c.mint, sym: p?.sym || null, criada: p?.criada || null, sol: c.sol, at: c.at });
  }
  E.medir[g.id] = M.filter((c) => agora - c.at < 86400000).slice(-500);
}
export async function volta(cfg, E, { agora = Date.now(), chamar = rpc, precos = mercado, avisar = push, checar = checarMoeda, boas = comprasBoas } = {}) {
  E.lidas ||= {}; E.grupos ||= {}; E.avisos ||= []; E.ult ||= {}; let mudou = false;
  for (const g of cfg.grupos || []) {
    if (g.ligado === false || (!g.de && !g.carteiras?.length) || agora - (E.ult[g.id] || 0) < (g.cadaSeg || 60) * 1000) continue;
    E.ult[g.id] = agora; mudou = true; const compras = []; let falhas = 0;
    if (g.de) { const b = await boas(g, agora).catch(() => ({ n: 0, falhou: true, compras: [] })); compras.push(...b.compras); E.saude ||= {}; E.saude[g.id] = { at: agora, ok: b.falhou ? 0 : 1, de: 1, n: b.n }; }
    // 01/01 23:58: com o grupo das baleias o RPC público passou a recusar (429) e o BANTHROPIC ficou sem leitura das 22:30 às 23:55. 3 recusas seguidas: para de insistir e o grupo descansa 2 min
    // 02/01 00:21: depois de uma recusa, a próxima volta começa de onde parou (antes começava sempre da 1ª e as do fim da lista nunca eram lidas), e grupo grande lê com mais calma
    else { let seg = 0; E.onde ||= {}; const N = g.carteiras.length, ini = (E.onde[g.id] || 0) % N, L = [...g.carteiras.slice(ini), ...g.carteiras.slice(0, ini)]; E.onde[g.id] = 0;
      for (let k = 0; k < N; k++) { try { compras.push(...await comprasDe(L[k], E, agora, chamar)); seg = 0; } catch (e) { falhas++; E.erro = e.message; if (/429|403/.test(e.message) && ++seg >= 3) { falhas += N - k - 1; E.onde[g.id] = (ini + k - 2 + N) % N; E.ult[g.id] = agora + Math.max(0, 120000 - (g.cadaSeg || 60) * 1000); break; } } await sleep(E.pausa ?? (N > 10 ? 450 : 150)); } }
    if (falhas) log(`${g.nome}: ${falhas} de ${g.carteiras.length} carteiras sem leitura (${String(E.erro).slice(0, 60)})`);
    if (!g.de) { E.saude ||= {}; E.saude[g.id] = { at: agora, ok: g.carteiras.length - falhas, de: g.carteiras.length }; }
    if (g.medir) { await medirSo(g, E, compras, agora, { precos, checar }); continue; }
    // 23/12 (Kerah, barra leve da ECHO): dev na lista negra ou market cap abaixo do piso não avisa e não volta a ser olhado.
    // Moeda tão nova que o DexScreener ainda não mostra espera até 3 min pelo market cap; se não aparecer, também fica fora
    const S = (E.grupos[g.id] ||= { vistos: {}, moedas: {} }), barrar = (n, porque) => { S.barrados = { ...(S.barrados || {}), [porque]: (S.barrados?.[porque] || 0) + 1 }; log(`${g.nome}: ${curto(n.mint)} barrada (${porque})`); };
    const novos = [...(S.espera || []), ...decidir(g, E, compras, agora)]; S.espera = []; if (!novos.length) continue; const P = await precos([...new Set(novos.map((a) => a.mint))]);
    for (const n of novos) {
      const p = P[n.mint];
      if (g.confirmaMin) { n.desde ||= agora; n.px0 ??= p?.px || null; const min = (agora - n.desde) / MIN;
        if (min < g.confirmaMin) { if (n.px0 || min < 5) S.espera.push(n); else barrar(n, 'sem preço na entrada'); continue; }
        if (!(p?.px > n.px0) || !(p.liq >= (g.liqMin || 5000))) { barrar(n, p?.px ? 'não segurou' : 'morreu'); continue; } }
      if (g.mcapMin && !p?.mcap) { n.desde ||= agora; if (agora - n.desde < 3 * MIN) S.espera.push(n); else barrar(n, 'sem market cap'); continue; }
      if (g.mcapMin && p.mcap < g.mcapMin) { barrar(n, 'market cap baixo'); continue; }
      // com a barra, o dev é procurado também no RugCheck; sem ela, só vale o que o Faro já sabe
      const r = await checar({ mint: n.mint, symbol: p?.sym || null, funil: `Vigia ${g.nome}`, log: () => {}, resolver: !!g.barraDev, blockchain: false }).catch(() => null);
      if ((g.barraDev || g.de) && r?.estado === 'bloqueada') { barrar(n, 'dev na lista negra'); continue; }
      const a = { g: g.id, mint: n.mint, sym: p?.sym || curto(n.mint), at: agora, px: p?.px || null, mcap: p?.mcap || null, c5: p?.c5 ?? null, v5: p?.v5 ?? null, idadeMin: p?.criada ? Math.round((agora - p.criada) / MIN) : null, negra: r?.estado === 'bloqueada', semDev: g.barraDev && r?.estado !== 'ok' || undefined, quem: n.quem.map((q) => ({ w: q.w, nome: q.nome, sol: q.sol, usd: q.usd, at: q.at, ...(q.dev ? { dev: q.dev } : {}) })) }; if (g.confirmaMin && n.px0) a.antes = +((p.px / n.px0 - 1) * 100).toFixed(1);
      E.avisos.unshift(a); log(`AVISO ${g.nome}: ${a.sym} (${texto(g, a, p, agora)})`);
      if (g.avisar !== false) await avisar({ titulo: `${a.idadeMin != null && a.idadeMin < 60 ? '🆕 ' : ''}${g.icone || '👁️'} ${g.nome}: ${a.sym}`, texto: texto(g, a, p, agora), mint: n.mint, chave: `vigia-${g.id}-${g.regra === 'primeira' ? n.quem[0].w.slice(0, 6) : ''}-${n.mint}` });
    }
  }
  if (await procurarDev(E, agora, checar)) mudou = true;
  const abertos = E.avisos.filter((a) => !a.fim);
  if (abertos.length && agora - (E.medido || 0) >= MIN) { E.medido = agora; mudou = true; const P = await precos([...new Set(abertos.map((a) => a.mint))]); if (Object.keys(P).length) for (const a of abertos) { if (!a.px && P[a.mint]?.px && agora - a.at < 5 * MIN) Object.assign(a, { px: P[a.mint].px, sym: P[a.mint].sym, mcap: P[a.mint].mcap }); acompanhar(a, P[a.mint], agora); } }
  E.avisos = E.avisos.filter((a) => agora - a.at < 30 * 86400000).slice(0, 1500);
  return mudou;
}
export const paraPainel = (cfg, E, agora = Date.now()) => ({ at: agora, grupos: (cfg.grupos || []).filter((g) => g.ligado !== false && !g.medir).map((g) => ({ ...resumo(g.de ? { ...g, n: E.saude?.[g.id]?.n || 0 } : g, E.avisos || []), dev: compararDev(g, E.avisos || []), barra: g.mcapMin || null, barrados: Object.values(E.grupos?.[g.id]?.barrados || {}).reduce((a, b) => a + b, 0), saude: E.saude?.[g.id] || null })), avisos: (E.avisos || []).slice(0, 200) });

if (process.argv[1] && EU === path.resolve(process.argv[1])) {
  const fim = Date.now() + Number(process.argv[2] || 3600) * 1000, arq = path.join(DIR(), 'vigias.json');
  let E = {}; try { E = JSON.parse(await readFile(arq, 'utf8')); } catch { /* primeira vez */ }
  log('vigias ligadas');
  while (Date.now() < fim) {
    try { const cfg = JSON.parse(await readFile(path.join(RAIZ, 'config.json'), 'utf8')).vigias || {}; if (cfg.ligado === false) break; if (await volta(cfg, E)) { await gravar(arq, E); await gravar(SAIDA(), paraPainel(cfg, E)); } } catch (e) { log(`erro: ${e.message}`); }
    await sleep(5000);
  }
  process.exit(0);
}
