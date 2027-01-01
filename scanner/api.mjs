// Consultas às APIs públicas (DexScreener e RugCheck). Não precisam de chave.

const DEX = 'https://api.dexscreener.com';
const RUG = 'https://api.rugcheck.xyz/v1';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 30/11 (verificação geral): o GeckoTerminal grátis aceita poucas consultas por minuto e dava "429" quase toda rodada.
// Todas as consultas a ele passam por aqui: pelo menos 2,5 s entre uma e outra e, depois de um 429, 60 s sem tentar
// (cada tentativa no limite estica o bloqueio e não traz nada)
// 06/12 (pedido da Kerah): FILA ÚNICA. A rodada, a vigia e o laço ao vivo são processos separados e cada um contava o
// próprio intervalo: juntos passavam do limite (~30 por minuto) e o GeckoTerminal bloqueava tudo (13 bloqueios numa
// hora). Agora os três dividem o mesmo arquivo (gt-fila.json): pelo menos GT_GAP ms entre QUALQUER consulta e, depois de
// um 429, a pausa vale para todos. Prioridade: vigia e laço ao vivo (compra e venda) são 'alta'; a rodada é 'baixa' e,
// além do intervalo geral, espera GT_GAP_BAIXA ms desde a última consulta dela, deixando vaga para as de alta.
// Sem acesso ao arquivo (ex.: GitHub Actions), volta ao controle só dentro do processo.
import { reserva } from './reserva.mjs';
import { mkdir as _mkdir, readFile as _readFile, writeFile as _writeFile, rename as _rename, rmdir as _rmdir, stat as _stat, readdir as _readdir, unlink as _unlink } from 'node:fs/promises';
import { createHash as _hash } from 'node:crypto';
import _path from 'node:path';
// 13/12 (Kerah): o laboratório e o Faro normal rodam no mesmo servidor (mesmo IP) e o limite do GeckoTerminal grátis é
// por IP. Cada um tinha a própria fila (/var/lib/faro-lab e /var/lib/faro) e, juntos, passavam do limite: 429 o tempo todo.
// Agora a fila é sempre a do Faro normal (/var/lib/faro, mesmo usuário faro), e os dois respeitam o mesmo intervalo e a mesma pausa
const GT_DIR = process.env.FARO_GT_DIR || '/var/lib/faro';
const GT_ARQ = _path.join(GT_DIR, 'gt-fila.json'), GT_LOCK = _path.join(GT_DIR, 'gt-fila.lock'), GT_CACHE = _path.join(GT_DIR, 'gt-cache');
// 24/12: o limite grátis caiu para uns 10 pedidos por minuto e com 3 s (20 por minuto) quase tudo vinha recusado. O intervalo
// agora começa em 7 s e se ajusta: cada recusa estica 40% (até 20 s), 10 min sem recusa encurtam 15% (até 6 s)
const GT_GAP = 7000, GT_GAP_MIN = 6000, GT_GAP_MAX = 20000, GT_ESPERA = { alta: 6000, baixa: 20000 };
// 24/12 02:40: com a fila mais lenta, a rodada ficou parada esperando a vez (de 85 s para mais de 7 min). Agora cada processo tem
// um tanto de espera por 2 min: 20 s na rodada e 6 s na vigia e no ao vivo (compra e venda não podem travar). Gastou, a consulta
// é adiada na hora, sem espera. A vez só é tomada por quem vai usar
let gtEsperas = [];
export function gtPodeEsperar(ms, prio, now) { gtEsperas = gtEsperas.filter((x) => now - x[0] < 120000); if (ms <= 0) return true; if (gtEsperas.reduce((a, x) => a + x[1], 0) + ms > GT_ESPERA[prio]) return false; gtEsperas.push([now, ms]); return true; }
export const gtIntervalo = (f, now) => { let g = f.gap || GT_GAP; if (now - (f.gapAt || 0) >= 600000) { if (f.gapAt) g = Math.max(GT_GAP_MIN, g * 0.85); f.gapAt = now; } f.gap = Math.round(g); return f.gap; };
export const gtEsticar = (f, now) => { f.gap = Math.round(Math.min(GT_GAP_MAX, (f.gap || GT_GAP) * 1.4)); f.gapAt = now; };
let gtPrio = 'baixa';
export function gtPrioridade(p) { gtPrio = p === 'alta' ? 'alta' : 'baixa'; }
let gtUltima = 0, gtBloqueadoAte = 0, gtSemArquivo = false;
async function gtTrava() {
  for (let i = 0; i < 100; i++) {
    try { await _mkdir(GT_LOCK); return true; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { const st = await _stat(GT_LOCK); if (Date.now() - st.mtimeMs > 5000) await _rmdir(GT_LOCK).catch(() => {}); } catch { /* sumiu */ }
      await sleep(30);
    }
  }
  return false;
}
async function gtLerFila() { try { return JSON.parse(await _readFile(GT_ARQ, 'utf8')); } catch { return {}; } }
async function gtGravarFila(f) { const tmp = `${GT_ARQ}.${process.pid}.tmp`; await _writeFile(tmp, JSON.stringify(f)); await _rename(tmp, GT_ARQ); }
async function gtBloquear() {
  gtBloqueadoAte = Date.now() + 60000;
  if (gtSemArquivo) return;
  try { if (await gtTrava()) { try { const f = await gtLerFila(); if ((f.bloqueadoAte || 0) < Date.now()) gtEsticar(f, Date.now()); f.bloqueadoAte = Math.max(f.bloqueadoAte || 0, gtBloqueadoAte); await gtGravarFila(f); } finally { await _rmdir(GT_LOCK).catch(() => {}); } } } catch { /* segue só no processo */ }
}
async function gtVez(url) {
  if (!url.includes('geckoterminal.com')) return;
  const pausa = (ate) => { const e = new Error(`429 limite de consultas em ${url} (GeckoTerminal em pausa)`); e.rateLimited = true; e.ate = ate; return e; };
  if (Date.now() < gtBloqueadoAte) throw pausa(gtBloqueadoAte);
  if (!gtSemArquivo) {
    try {
      await _mkdir(GT_DIR, { recursive: true });
      if (await gtTrava()) {
        let vez;
        try {
          const f = await gtLerFila(), now = Date.now();
          if ((f.bloqueadoAte || 0) > now) { gtBloqueadoAte = f.bloqueadoAte; throw pausa(f.bloqueadoAte); }
          const gap = gtIntervalo(f, now); vez = Math.max(now, (f.ultima || 0) + gap, gtPrio === 'baixa' ? (f.ultimaBaixa || 0) + gap * 1.5 : 0);
          if (!gtPodeEsperar(vez - now, gtPrio, now)) { const e = new Error(`fila do GeckoTerminal cheia; ${url} fica para a próxima`); e.rateLimited = true; throw e; }
          f.ultima = vez; if (gtPrio === 'baixa') f.ultimaBaixa = vez;
          f.n = (f.n || 0) + 1; f.porMin = (f.porMin || []).filter((x) => vez - x < 60000).concat(vez);
          await gtGravarFila(f);
        } finally { await _rmdir(GT_LOCK).catch(() => {}); }
        const falta = vez - Date.now(); if (falta > 0) await sleep(falta);
        gtUltima = Date.now();
        return;
      }
    } catch (e) { if (e.rateLimited) throw e; gtSemArquivo = true; }
  }
  const falta = gtUltima + (process.env.FARO_GT_SEM_PAUSA ? 0 : GT_GAP) - Date.now(); if (falta > 0) await sleep(falta);
  gtUltima = Date.now();
}
// 13/12 (Kerah): CACHE COMPARTILHADO DO GECKOTERMINAL. O Faro normal grava cada resposta do GeckoTerminal em
// /var/lib/faro/gt-resp; o laboratório (FARO_LAB) lê de lá antes de consultar. As listas (em alta e migradas) o
// laboratório nunca consulta sozinho, só reaproveita as do Faro normal; consulta própria (pela fila única) só para
// gráficos e transações que o Faro normal não buscou. O Faro normal NÃO lê o cache (compra e venda sempre com dado fresco).
const GT_RESP = _path.join(GT_DIR, 'gt-resp');
const GT_LAB = !!process.env.FARO_LAB;
const gtArqResp = (url) => _path.join(GT_RESP, `${_hash('sha1').update(url).digest('hex')}.json`);
async function gtGuardar(url, j) {
  try {
    await _mkdir(GT_RESP, { recursive: true });
    const a = gtArqResp(url), tmp = `${a}.${process.pid}.tmp`; await _writeFile(tmp, JSON.stringify(j)); await _rename(tmp, a);
    if (Math.random() < 0.005) { const agora = Date.now(); for (const f of await _readdir(GT_RESP)) { try { const x = _path.join(GT_RESP, f); if (agora - (await _stat(x)).mtimeMs > 3600000) await _unlink(x); } catch { /* outro apagou */ } } }
  } catch { /* sem cache */ }
}
const gtLista = (url) => /\/(trending_pools|new_pools)\?/.test(url) && !/duration=24h/.test(url);
async function gtDoFaro(url) {
  try {
    const a = gtArqResp(url), idade = Date.now() - (await _stat(a)).mtimeMs;
    const max = gtLista(url) ? 300000 : /\/trades/.test(url) ? 60000 : 120000;
    return idade <= max ? JSON.parse(await _readFile(a, 'utf8')) : null;
  } catch { return null; }
}
export async function getJson(url, { timeoutMs = 15000, retries = 2, headers = {} } = {}) {
  if (GT_LAB && url.includes('geckoterminal.com')) {
    const c = await gtDoFaro(url);
    if (c) return c;
    if (gtLista(url)) { const e = new Error(`lista do GeckoTerminal ainda não veio do Faro normal (${url.split('?')[0].split('/').pop()}); o laboratório não consulta sozinho`); e.esperaFaro = true; throw e; }
  }
  await gtVez(url);
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { accept: 'application/json', ...headers } });
      if (res.status === 429) {
        if (url.includes('geckoterminal.com')) await gtBloquear();
        const err = new Error(`429 limite de consultas em ${url}`);
        err.rateLimited = true;
        throw err;
      }
      if (!res.ok) throw new Error(`${res.status} em ${url}`);
      const j = await res.json();
      if (url.includes('geckoterminal.com')) await gtGuardar(url, j);
      return j;
    } catch (e) {
      lastErr = e;
      if (e.rateLimited) throw e;
      await sleep(800 * (i + 1));
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr;
}

// Moedas novas com perfil, boosts e takeovers (é de onde vêm os lançamentos "com profile" do seu filtro)
export async function getSolanaCandidates(log) {
  const sources = [
    ['perfis novos', '/token-profiles/latest/v1'],
    ['boosts recentes', '/token-boosts/latest/v1'],
    ['mais impulsionadas', '/token-boosts/top/v1'],
    ['community takeovers', '/community-takeovers/latest/v1'],
  ];
  const found = new Map();
  for (const [label, path] of sources) {
    try {
      const data = await getJson(DEX + path);
      const list = Array.isArray(data) ? data : [];
      let n = 0;
      for (const item of list) {
        if (item?.chainId !== 'solana' || !item?.tokenAddress) continue;
        if (!found.has(item.tokenAddress)) {
          found.set(item.tokenAddress, {
            mint: item.tokenAddress,
            source: label,
            icon: item.icon || null,
            description: item.description || '',
            links: (item.links || []).map((l) => ({ label: l.label || l.type || 'link', url: l.url })).filter((l) => l.url).slice(0, 4),
          });
          n++;
        }
      }
      log(`DexScreener ${label}: ${n} moedas Solana`);
    } catch (e) {
      log(`Falha em DexScreener ${label}: ${e.message}`, true);
    }
  }
  // Em alta no GeckoTerminal: pega moedas que estão subindo forte mesmo sem perfil pago no DexScreener
  // (casos FLOOR e MEOWL em 16/11: o robô só viu depois do pico)
  const SKIP = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
  // + pools novos na PumpSwap: a moeda acabou de sair da curva da pump.fun e ganhou liquidez de verdade (o robô vê na hora da migração)
  const GT = 'https://api.geckoterminal.com/api/v2/networks/solana';
  // 30/11 (verificação geral): 3 consultas por rodada em vez de 5. As mais frescas (em alta 5 min e migradas agora) toda
  // rodada; as páginas de 1 h se alternam (rodada par: página 1, ímpar: página 2 e migradas página 2)
  const par = Math.floor(Date.now() / 120000) % 2 === 0;
  for (const [label, url, src] of [
    ['em alta (5min)', `${GT}/trending_pools?duration=5m&page=1`, 'em alta (GeckoTerminal)'],
    ['migradas para a PumpSwap', `${GT}/new_pools?page=1`, 'migrou para a PumpSwap'],
    ...(par ? [['em alta (1h)', `${GT}/trending_pools?duration=1h&page=1`, 'em alta (GeckoTerminal)']]
      : [['em alta (1h) 2', `${GT}/trending_pools?duration=1h&page=2`, 'em alta (GeckoTerminal)'], ['migradas para a PumpSwap 2', `${GT}/new_pools?page=2`, 'migrou para a PumpSwap']]),
  ]) {
    try {
      const j = await getJson(url, { headers: { accept: 'application/json;version=20230302' }, retries: 1 });
      let n = 0;
      for (const pool of j?.data || []) {
        const mint = String(pool?.relationships?.base_token?.data?.id || '').replace(/^solana_/, '');
        if (!mint || SKIP.has(mint) || found.has(mint)) continue;
        // pools da PumpSwap com mais de 1h já foram vistos antes (ou não interessam): só os recém-migrados
        if (src === 'migrou para a PumpSwap' && (pool?.relationships?.dex?.data?.id !== 'pumpswap' || Date.now() - Date.parse(pool?.attributes?.pool_created_at || 0) > 3600000)) continue;
        found.set(mint, { mint, source: src, icon: null, description: '', links: [] });
        n++;
      }
      log(`GeckoTerminal ${label}: ${n} moedas novas`);
    } catch (e) {
      log(`Falha em GeckoTerminal ${label}: ${e.message}`, true);
      if (e.rateLimited) break;
    }
  }
  // Rankings da Jupiter (19/11): em alta (5 min e 1h), mais negociadas e maior "organic score" (volume de gente de
  // verdade, não de robô). Precisa da chave da Jupiter; sem ela, pula. Só moedas com o primeiro pool de até 24h
  // (as grandes antigas do ranking, como SOL e JUP, nem entram). As que já vieram de outra fonte ganham só a nota orgânica.
  const jupKey = (process.env.JUPITER_API_KEY || '').trim();
  const jup = new Map();
  if (jupKey) {
    for (const [label, cat] of [['em alta (5min)', 'toptrending/5m'], ['em alta (1h)', 'toptrending/1h'], ['mais negociadas (1h)', 'toptraded/1h'], ['organic score (1h)', 'toporganicscore/1h']]) {
      try {
        const list = await getJson(`https://api.jup.ag/tokens/v2/${cat}?limit=100`, { headers: { 'x-api-key': jupKey }, retries: 1 });
        let n = 0;
        for (const tk of Array.isArray(list) ? list : []) {
          const mint = tk?.id; if (!mint || SKIP.has(mint)) continue;
          const born = Date.parse(tk.firstPool?.createdAt || tk.createdAt || 0);
          if (!born || Date.now() - born > 24 * 3600000) continue;
          const j = jup.get(mint) || { organic: tk.organicScore ?? null, organicLabel: tk.organicScoreLabel || null, listas: [], holders: tk.holderCount ?? null, verificada: !!tk.isVerified };
          if (!j.listas.includes(label)) j.listas.push(label);
          jup.set(mint, j);
          if (!found.has(mint)) { found.set(mint, { mint, source: 'em alta (Jupiter)', icon: tk.icon || null, description: '', links: [], soJupiter: true }); n++; }
        }
        log(`Jupiter ${label}: ${n} moedas novas`);
      } catch (e) {
        log(`Falha em Jupiter ${label}: ${e.message}`, true);
        if (e.rateLimited) break;
      }
    }
  }
  for (const [mint, j] of jup) { const c = found.get(mint); if (c) c.jup = j; }
  // Moedas já conhecidas que estão nos rankings da Jupiter também recebem a nota orgânica (a rodada atualiza)
  const out = [...found.values()];
  out.jupiter = jup;
  return out;
}

// Dados de mercado de até 30 moedas por consulta
export async function getMarketData(mints, log) {
  const byMint = new Map();
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    try {
      const pairs = await getJson(`${DEX}/tokens/v1/solana/${chunk.join(',')}`);
      for (const p of Array.isArray(pairs) ? pairs : []) {
        const mint = p?.baseToken?.address;
        if (!mint || !chunk.includes(mint)) continue;
        if (!byMint.has(mint)) byMint.set(mint, []);
        byMint.get(mint).push(p);
      }
    } catch (e) {
      log(`Falha ao buscar mercado (lote ${i / 30 + 1}): ${e.message}`, true);
    }
    await sleep(250);
  }
  return byMint;
}

// 31/12 (YUTO): a consulta de várias moedas às vezes devolve só um par vazio (a curva antiga) e a liquidez parecia zerada, com US$ 39 mil de verdade.
// Aqui vêm todos os pares da moeda. null = não deu para ler
export async function paresDaMoeda(mint, buscar = (u) => getJson(u, { timeoutMs: 8000, retries: 1 })) {
  try { const r = await buscar(`${DEX}/token-pairs/v1/solana/${mint}`); return Array.isArray(r) ? r.filter((p) => p?.baseToken?.address === mint) : null; } catch { return null; }
}

// 30/12: rugGuardar(ms) faz ESTE processo reaproveitar o relatório por ms (só o perfil Kerah usa: ele lê a mesma moeda várias vezes). Os outros sempre consultam
// 30/12 23:10 (Kerah: "já teve dia que entrou muito lixo porque o RugCheck tinha caído"): RugCheck falhou, demorou ou veio vazio = os donos são lidos direto da
// blockchain (getOwnRugReport). Depois de 3 falhas seguidas fica 1 min só na blockchain e aí tenta o RugCheck de novo: volta sozinho para ele
// 31/12 01:20 (Hibidi e MONAKA): RugCheck e blockchain recusando ao mesmo tempo (429) deixavam o perfil Kerah sem ler dono nem dev. A Jupiter tem os 100 maiores donos
export async function donosPelaJupiter(mint, buscar = (u) => getJson(u, { timeoutMs: 6000, retries: 0 })) {
  const [h, t] = await Promise.all([buscar(`https://datapi.jup.ag/v1/holders/${mint}`), buscar(`https://datapi.jup.ag/v1/assets/search?query=${mint}`)]), x = (Array.isArray(t) ? t : []).find((y) => y?.id === mint), sup = Number(x?.totalSupply), L = (h?.holders || []).filter((y) => y?.address && Number(y.amount) > 0); if (!L.length || !(sup > 0)) throw new Error('Jupiter sem os donos');
  const pool = (y) => (y.tags || []).length > 0; return { mint, creator: x.dev || null, creatorTokens: null, topHolders: L.map((y) => ({ address: y.address, owner: y.address, pct: +(Number(y.amount) / sup * 100).toFixed(4), insider: (y.holderTags || []).includes('insider') })), knownAccounts: Object.fromEntries(L.filter(pool).map((y) => [y.address, { type: 'AMM' }])), totalHolders: Number(x.holderCount) || null, _proprio: true, _jupiter: true, _devMints: Number(x.audit?.devMints) || 0 };
}
const RUG_EST = { falhas: 0, pausaAte: 0, fora: false };
export async function relatorioDonos(mint, { rug = (m) => getJson(`${RUG}/tokens/${m}/report`, { timeoutMs: 8000, retries: 0 }), proprio = (m) => getOwnRugReport(m), jup = donosJup ? (m) => donosPelaJupiter(m) : null, agora = Date.now } = {}) {
  if (agora() >= RUG_EST.pausaAte) {
    try { const r = await rug(mint); if (!r || !Array.isArray(r.topHolders) || !r.topHolders.length) throw Object.assign(new Error('RugCheck sem os donos'), { oco: true }); if (RUG_EST.fora) console.log('[donos] RugCheck voltou: usando ele de novo'); RUG_EST.falhas = 0; RUG_EST.fora = false; return r; }
    catch (e) { if (!e.oco && ++RUG_EST.falhas >= 3) { RUG_EST.pausaAte = agora() + 60000; if (!RUG_EST.fora) console.log(`[donos] RugCheck fora (${e.message}): lendo os donos direto da blockchain, tento ele de novo a cada 1 min`); RUG_EST.fora = true; RUG_EST.falhas = 2; } }
  }
  let r = await proprio(mint).catch(() => null); if (!r?.topHolders?.length && jup) r = await jup(mint).catch(() => null); if (!r?.topHolders?.length) throw new Error('sem leitura dos donos (RugCheck, blockchain e Jupiter)'); return r;
}
let rugRes = false, donosJup = false; export function rugReserva(v, comJupiter = false) { rugRes = !!v; donosJup = !!comJupiter; } // comJupiter: só na compra do perfil Kerah, para a nota que VENDE não mudar de fonte
// // liga a reserva em todas as leituras deste processo (perfil Kerah e vigia)
let rugMs = 0; const rugMem = new Map(); export function rugGuardar(ms) { rugMs = ms; }
export async function getRugReport(mint) {
  const pedir = rugRes ? () => relatorioDonos(mint) : () => getJson(`${RUG}/tokens/${mint}/report`, { timeoutMs: rugMs ? 8000 : 20000, retries: rugMs ? 0 : 1 }); if (!rugMs) return pedir();
  const g = rugMem.get(mint); if (g && Date.now() - g.at < rugMs) return g.p; const p = pedir(); rugMem.set(mint, { at: Date.now(), p }); p.catch(() => rugMem.delete(mint)); if (rugMem.size > 300) rugMem.delete(rugMem.keys().next().value); return p;
}

// Moedas que estão na sua carteira (lê só o endereço público; não precisa de chave)
const IGNORE = new Set([
  'So11111111111111111111111111111111111111112', // SOL embrulhado
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);
const STABLE = new Set(['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];

const RPC = () => process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
// 10/12: este rpc() era um endpoint só, sem reserva nem timeout. Quando ele passou a recusar o
// servidor, TODA a leitura das carteiras seguidas nas rodadas morreu em silêncio (a aba Carteiras
// zerou: nenhum seguidaEv gravado) enquanto o "Compraram agora" seguia normal — o ao-vivo já tinha
// rotação de RPCs. Agora é a mesma ideia: o RPC do servidor primeiro (é o que libera o
// getTokenAccountsByOwner), com reservas públicas atrás e timeout de 12 s por tentativa.
const RPCS = () => [...new Set([RPC(), 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'])];
let rpcIdx = 0;
// 13/12 (Kerah, mais carteiras seguidas): conta as chamadas ao RPC por dia e por destino (o do robô é o que tem cota)
const RPC_USO = { dia: null, robo: 0, publico: 0 };
export function rpcUso() { return { ...RPC_USO }; }
function contaRpc(url) { const d = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10); if (RPC_USO.dia !== d) { RPC_USO.dia = d; RPC_USO.robo = 0; RPC_USO.publico = 0; } if (/publicnode|mainnet-beta/.test(url)) RPC_USO.publico++; else RPC_USO.robo++; }
// 22/12: a ordem é fixada no começo (base). Antes o rpcIdx mudava a cada erro no meio do laço, a conta pulava endereços e
// repetia o que tinha acabado de falhar. naoNulo: resposta vazia (servidor atrasado ou sem histórico) também tenta o próximo
async function rpc(method, params, { naoNulo = false } = {}) {
  let erro = null, respondeu = false, semMarcador = false;
  const lista = RPCS(), base = rpcIdx;
  for (let k = 0; k < lista.length; k++) {
    const url = lista[(base + k) % lista.length];
    contaRpc(url);
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) });
      if (res.status === 429) { const e = new Error('RPC pediu pausa (429)'); e.rateLimited = true; throw e; }
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
      const j = await res.json();
      if (j.error) throw new Error(j.error.message || 'erro no RPC');
      if (naoNulo && j.result == null) { respondeu = true; continue; }
      return j.result;
    } catch (e) { erro = e; if (/not found/i.test(e.message || '')) semMarcador = true; else rpcIdx = (base + k + 1) % lista.length; }
  }
  if (respondeu) return null;
  if (semMarcador) erro.semMarcador = true; // um dos servidores não conhece mais a assinatura pedida, mesmo que o último erro seja outro
  throw erro;
}

// 22/12: transações novas de uma carteira desde lastSig. Quando o servidor não guarda mais a transação do marcador, ele
// responde "Transaction ... not found", e a carteira ficava parada para sempre (6 das carteiras em prova estavam assim).
// Agora busca sem o marcador e corta pela data (desde) ou pelo próprio marcador, se ele aparecer na lista.
// topo = a transação mais nova que existe, para remarcar o ponto mesmo sem nada recente
export async function assinaturasNovas(chamar, dono, lastSig, { limit = 100, desde = 0 } = {}) {
  try {
    const sigs = (await chamar('getSignaturesForAddress', [dono, { limit, ...(lastSig ? { until: lastSig } : {}) }])) || [];
    return { sigs, topo: sigs[0] || null, refeito: false };
  } catch (e) {
    if (!lastSig || !(e.semMarcador || /not found/i.test(e.message || ''))) throw e;
    const todas = (await chamar('getSignaturesForAddress', [dono, { limit }])) || [];
    const i = todas.findIndex((s) => s.signature === lastSig);
    const sigs = (i >= 0 ? todas.slice(0, i) : todas).filter((s) => !s.blockTime || s.blockTime * 1000 >= desde);
    return { sigs, topo: todas[0] || null, refeito: true };
  }
}

// 30/11: contas de moeda da carteira, uma por uma (para o painel fechar as mortas). O RPC público do painel
// (publicnode) bloqueia esta consulta ("Request blocked"); o servidor usa o RPC do robô
export async function getTokenAccounts(owner) {
  const out = [];
  for (const programId of TOKEN_PROGRAMS) {
    const r = await rpc('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed' }]);
    for (const a of r?.value || []) { const i = a.account?.data?.parsed?.info; if (i?.mint) out.push({ conta: a.pubkey, prog: programId, mint: i.mint, raw: i.tokenAmount?.amount || '0', ui: Number(i.tokenAmount?.uiAmount || 0), congelada: i.state === 'frozen' }); }
  }
  return out;
}

// Memos recentes da carteira (para o interruptor da compra automática) e quem assinou uma transação
export async function getMemos(owner) {
  const sigs = await rpc('getSignaturesForAddress', [owner, { limit: 40 }]);
  return (sigs || []).filter((x) => x.memo).map((x) => ({ sig: x.signature, memo: x.memo, at: (x.blockTime || 0) * 1000, err: x.err }));
}
// 19/12 (lista negra de devs): criador pela blockchain, quem assinou a 1ª transação da moeda (a criação).
// Reserva para quando a pump.fun não responde. Até `paginas` x 1000 assinaturas (moeda nova tem bem menos)
export async function criadorNaBlockchain(mint, paginas = 6) { // 22/12: eram 3; moeda movimentada passa de 3.000 transações e o dev nunca era achado
  let antes = null, ultima = null;
  for (let i = 0; i < paginas; i++) {
    const sigs = (await rpc('getSignaturesForAddress', [mint, antes ? { limit: 1000, before: antes } : { limit: 1000 }])) || [];
    if (!sigs.length) break;
    ultima = sigs[sigs.length - 1]; antes = ultima.signature;
    if (sigs.length < 1000) break;
    if (i === paginas - 1) return null; // moeda antiga demais: não achou a criação
  }
  if (!ultima) return null;
  const tx = await rpc('getTransaction', [ultima.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
  const k = (tx?.transaction?.message?.accountKeys || []).find((x) => x.signer);
  return (k?.pubkey || k) || null;
}
// 22/12: como a moeda chegou na carteira? 'transferencia' = quem perdeu a moeda assinou o envio (um dono mandou para ela);
// 'compra' = a moeda saiu de quem não assinou (a pool) e alguém que assinou pagou em SOL ou dólar. O pagador pode ser OUTRA
// carteira (caso AU3Ltb: a Em8J3g paga em USDC e a moeda cai na AU3Ltb). null = a transação não trouxe a moeda para ela
export function origemNaTx(tx, dono, mint) {
  const meta = tx?.meta; if (!meta || meta.err) return null;
  const keys = tx.transaction?.message?.accountKeys || [], assina = new Set(keys.filter((k) => k?.signer).map((k) => k.pubkey));
  const v = new Map(), somar = (arr, s) => { for (const b of arr || []) { const k = `${b.owner}|${b.mint}`; v.set(k, (v.get(k) || 0) + s * Number(b.uiTokenAmount?.uiAmount || 0)); } };
  somar(meta.preTokenBalances, -1); somar(meta.postTokenBalances, 1);
  if (!((v.get(`${dono}|${mint}`) || 0) > 0)) return null;
  let pagou = false;
  for (const [k, d] of v) {
    const [o, m] = k.split('|');
    if (m === mint && d < 0 && o !== dono && assina.has(o)) return 'transferencia';
    if (d < 0 && assina.has(o) && (STABLE.has(m) || m === 'So11111111111111111111111111111111111111112')) pagou = true;
  }
  // SOL comum: descontando taxa e aluguel de contas (até 0,005 SOL não conta como pagamento)
  keys.forEach((k, i) => { if (k?.signer && (Number(meta.preBalances?.[i] || 0) - Number(meta.postBalances?.[i] || 0) - (i === 0 ? Number(meta.fee || 0) : 0)) / 1e9 > 0.005) pagou = true; });
  return pagou ? 'compra' : 'transferencia';
}
// Lê o histórico da conta da moeda. Uma transferência basta para valer 'transferencia'. null = não deu para ler agora
export async function origemDaMoeda(conta, dono, mint, { max = 12 } = {}) {
  const sigs = ((await rpc('getSignaturesForAddress', [conta, { limit: max }])) || []).filter((s) => !s.err);
  let v = null;
  for (const s of sigs) {
    const tx = await rpc('getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }], { naoNulo: true });
    if (!tx) return null;
    const o = origemNaTx(tx, dono, mint); if (o === 'transferencia') return o; if (o) v = o;
  }
  return v;
}
// 23/12: ritmo de uma carteira (até 1.000 transações mais novas, 1 consulta): quantas por dia e em quantos dias mexeu
export async function ritmoDaCarteira(dono, agora = Date.now()) {
  const s = ((await rpc('getSignaturesForAddress', [dono, { limit: 1000 }])) || []).filter((x) => x.blockTime && agora - x.blockTime * 1000 < 14 * 86400000);
  if (!s.length) return { dia: 0, dias: 0, n: 0 };
  const t = s.map((x) => x.blockTime * 1000), vao = Math.max(3600000, (s.length >= 1000 ? t[0] : agora) - t[t.length - 1]);
  // transações em menos de um dia: conta o que foi visto, sem projetar uma rajada curta para 24 h, a não ser quando a lista encheu
  return { dia: Math.round(s.length / (s.length >= 1000 ? vao / 86400000 : Math.max(1, vao / 86400000))), dias: s.length >= 1000 ? null : new Set(t.map((x) => new Date(x - 3 * 3600000).toISOString().slice(0, 10))).size, n: s.length };
}
export async function txSigner(sig) {
  const tx = await getTx(sig);
  const keys = tx?.transaction?.message?.accountKeys || [];
  return keys.find((k) => k.signer)?.pubkey || null;
}

// 30/12: leitura da carteira da Kerah sem depender de um servidor só. A Alchemy bateu o limite do mês, o publicnode recusa esta consulta (403)
// e o público da Solana recusa às vezes: a vigia ficava sem ver a carteira. Última reserva: a Jupiter, que devolve as mesmas contas
let jupLida = { dono: null, at: 0, j: null };
export async function contasPelaJupiter(dono, filtro = {}) {
  if (jupLida.dono !== dono || Date.now() - jupLida.at > 3000) {
    const k = process.env.JUPITER_API_KEY, op = [...(k ? [['https://api.jup.ag', { 'x-api-key': k }]] : []), ['https://lite-api.jup.ag', {}]]; let j = null, erro = null;
    for (const [base, headers] of op) { try { const r = await fetch(`${base}/ultra/v1/holdings/${dono}`, { headers, signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(`Jupiter HTTP ${r.status}`); j = await r.json(); if (j?.amount == null || !j.tokens || typeof j.tokens !== 'object') throw new Error('Jupiter respondeu sem as contas'); break; } catch (e) { erro = e; j = null; } }
    if (!j) throw erro; jupLida = { dono, at: Date.now(), j };
  }
  return Object.entries(jupLida.j.tokens).flatMap(([mint, l]) => (l || []).map((c) => [mint, c])).filter(([mint, c]) => (!filtro.programId || c.programId === filtro.programId) && (!filtro.mint || mint === filtro.mint)).map(([mint, c]) => ({ pubkey: c.account, account: { executable: false, owner: c.programId, lamports: Number(c.lamports) || 0, rentEpoch: 0, data: { program: 'spl-token', space: 165, parsed: { type: 'account', info: { mint, owner: dono, isNative: false, state: c.isFrozen ? 'frozen' : 'initialized', tokenAmount: { amount: String(c.amount), decimals: c.decimals, uiAmount: c.uiAmount, uiAmountString: c.uiAmountString } } } } } }));
}
// 30/12: a compra e a venda do robô falavam só com a Alchemy; no limite do mês, nem compra nem venda saía. Agora cada pedido passa para o próximo
// servidor quando um recusa (o mesmo pedido assinado pode ir a mais de um: a rede só aceita uma vez). Lembra por 5 min qual atendeu cada consulta
const RPC_BOM = {};
export async function fetchRpc(_url, opt = {}) {
  let q = {}; try { q = JSON.parse(opt.body); } catch { /* pedido em lote ou vazio */ }
  // reserva() = chave da Helius colada no painel (reserva.mjs) ou SOLANA_RPC_URL_2: só para comprar, vender e conferir a transação, para a cota dela não acabar com as leituras
  const L = [...new Set([reserva(), ...RPCS()].filter(Boolean))], m = q.method || '-', b = RPC_BOM[m], ord = b && Date.now() - b.at < 300000 && L.includes(b.url) ? [b.url, ...L.filter((u) => u !== b.url)] : L; let ruim = null, erro = null;
  for (const url of ord) {
    contaRpc(url);
    try { const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(12000) }); if (r.ok) { if (b?.url !== url || Date.now() - b.at > 60000) RPC_BOM[m] = { url, at: b?.url === url ? b.at : Date.now() }; return r; } if (r.status < 500 && ![401, 402, 403, 404, 408, 429].includes(r.status)) return r; ruim = r; } catch (e) { erro = e; }
  }
  delete RPC_BOM[m];
  if (m === 'getTokenAccountsByOwner') { try { const value = await contasPelaJupiter(q.params[0], q.params[1]); return new Response(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: { context: { slot: 0 }, value } }), { status: 200, headers: { 'Content-Type': 'application/json' } }); } catch { /* devolve a recusa */ } }
  if (ruim) return ruim; throw erro || new Error('nenhum RPC respondeu');
}

// 30/12: chama o 1º; se ele falhar ou demorar mais de `ms`, chama o 2º também e fica com quem responder primeiro. Os dois falhando, vale o erro do 1º
export function primeiroQueResponder(a, b, ms) {
  return new Promise((ok, no) => {
    let erro = null, faltam = 2, foi = false; const falhou = (e, um) => { if (um) erro = e; if (--faltam === 0) no(erro || e); }, reserva = () => { if (foi) return; foi = true; clearTimeout(t); b().then(ok, (e) => falhou(e, false)); };
    const t = setTimeout(reserva, ms); a().then((v) => { foi = true; clearTimeout(t); ok(v); }, (e) => { falhou(e, true); reserva(); });
  });
}
export async function getWalletHoldings(owner) {
  const out = new Map();
  for (const programId of TOKEN_PROGRAMS) {
    const r = await primeiroQueResponder(() => rpc('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed' }]), async () => ({ value: await contasPelaJupiter(owner, { programId }) }), 400);
    for (const acc of r?.value || []) {
      const info = acc.account?.data?.parsed?.info;
      const amount = Number(info?.tokenAmount?.uiAmount || 0);
      if (!info?.mint || amount < 1e-6 || IGNORE.has(info.mint)) continue; // poeira (ex.: sobra de rota da Jupiter) não conta
      const cur = out.get(info.mint) || { mint: info.mint, amount: 0, decimals: info.tokenAmount.decimals };
      cur.amount += amount;
      out.set(info.mint, cur);
    }
  }
  return [...out.values()];
}

export async function getSolBalance(owner) {
  const r = await rpc('getBalance', [owner]);
  return Number(r?.value || 0) / 1e9;
}

// Compras e vendas da carteira, lidas das transações (só leitura).
// Processa das mais antigas para as mais novas, no máximo maxTx por rodada, continuando de onde parou.
// Últimas compras/vendas (para a vigia saber o preço de entrada de uma compra feita há poucos minutos)
export async function getRecentOps(owner, n = 12) {
  const sigs = await rpc('getSignaturesForAddress', [owner, { limit: n }]);
  const ops = [];
  for (const x of (sigs || []).filter((y) => !y.err)) {
    const tx = await getTx(x.signature);
    if (tx && !tx.meta?.err) ops.push(...parseOps(tx, owner, x.signature));
    await sleep(120);
  }
  return ops;
}
export async function getWalletIncoming(owner, limit = 60) {
  const sigs = await rpc('getSignaturesForAddress', [owner, { limit }]);
  const ins = [];
  for (const x of (sigs || []).filter((y) => !y.err)) {
    const tx = await getTx(x.signature);
    if (tx && !tx.meta?.err) { const r = parseIncoming(tx, owner, x.signature); if (r) ins.push(r); }
    await sleep(150);
  }
  return ins;
}
// 30/11: recentes = lê as transações mais novas primeiro e pula o atraso (carteira seguida com o sino ligado)
// desde: só vale quando o marcador se perdeu (ver assinaturasNovas); quem chama já descarta operação repetida
export async function getWalletOps(owner, lastSig, maxTx = 40, recentes = false, desde = 0) {
  const { sigs, topo } = await assinaturasNovas(rpc, owner, lastSig, { limit: 100, desde });
  const fresh = (sigs || []).filter((x) => !x.err);
  const batch = (recentes ? fresh.slice(0, maxTx) : fresh.slice(-maxTx)).reverse(); // as mais antigas das novas (ou as mais novas), em ordem cronológica
  const ops = [], ins = [];
  let lida = lastSig || null, parou = false;
  for (const x of batch) {
    const tx = await getTx(x.signature);
    // 22/12: transação recente que nenhum servidor devolveu ainda: para aqui e lê de novo na próxima rodada. Antes o
    // marcador passava por cima e a compra ou venda se perdia
    if (!tx && x.blockTime && Date.now() - x.blockTime * 1000 < 10 * 60000) { parou = true; break; }
    lida = x.signature;
    if (tx && !tx.meta?.err) { ops.push(...parseOps(tx, owner, x.signature)); const r = parseIncoming(tx, owner, x.signature); if (r) ins.push(r); }
    await sleep(150);
  }
  const newest = parou ? lida : recentes && fresh.length ? fresh[0].signature : batch.length ? batch[batch.length - 1].signature : (topo?.signature || lastSig || null);
  return { ops, ins, lastSig: newest, pending: Math.max(0, fresh.length - batch.length) };
}

// 29/11: relê transações já guardadas (para corrigir operações lidas com a regra antiga)
export async function reparseOps(owner, sigs) {
  const out = [];
  for (const sig of sigs) {
    const tx = await getTx(sig);
    if (tx && !tx.meta?.err) out.push(...parseOps(tx, owner, sig));
    await sleep(150);
  }
  return out;
}

// 22/12 (pedido da Kerah): venda que o robô não leu na hora (SHRINCS, The Chosen e outras). A compra guardada diz qual é a
// conta da moeda na carteira; o histórico dessa conta tem poucas transações e mostra a venda que faltou.
// Devolve { ops, motivo }. Só devolve venda com valor confiável: sem valor lido seria um -100% falso no resultado.
// Moeda queimada (Fechar mortas) é perda de verdade: entra com 0 SOL e queimada: 1
export async function acharOpsPerdidas(owner, mint, buySig, conhecidas) {
  const compra = await getTx(buySig);
  if (!compra) return { ops: [], motivo: 'o servidor não achou a compra' };
  const chaves = (compra.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey));
  const conta = chaves[(compra.meta?.postTokenBalances || []).find((b) => b.owner === owner && b.mint === mint)?.accountIndex];
  if (!conta) return { ops: [], motivo: 'não achei a conta da moeda na compra' };
  const sigs = await rpc('getSignaturesForAddress', [conta, { limit: 100 }]) || [];
  if (!sigs.some((x) => x.signature === buySig)) return { ops: [], motivo: 'o servidor não tem o histórico completo dessa conta' };
  const ops = [], ins = []; let motivo = null, semValor = null;
  for (const x of sigs.filter((y) => !y.err && !conhecidas.has(y.signature)).reverse().slice(0, 30)) {
    const tx = await getTx(x.signature); await sleep(150);
    if (!tx) { motivo = `transação ${x.signature.slice(0, 8)} não veio`; continue; }
    if (tx.meta?.err) continue;
    const o = parseOps(tx, owner, x.signature).find((y) => y.mint === mint);
    if (!o) {
      const soma = (arr) => (arr || []).filter((b) => b.owner === owner && b.mint === mint).reduce((n, b) => n + Number(b.uiTokenAmount?.uiAmount || 0), 0);
      if (Math.abs(soma(tx.meta?.postTokenBalances) - soma(tx.meta?.preTokenBalances)) > 1e-6) motivo = `transação ${x.signature.slice(0, 8)} mexe em mais de uma moeda`;
      continue;
    }
    const ins2 = [...(tx.transaction?.message?.instructions || []), ...(tx.meta?.innerInstructions || []).flatMap((y) => y.instructions || [])];
    if (o.tokens < 0 && Math.abs(o.sol) < 0.0005 && !o.stable && ins2.some((y) => /^burn/.test(y.parsed?.type || '') && y.parsed?.info?.mint === mint)) Object.assign(o, { sol: 0, k: 1, queimada: 1 });
    else if (o.tokens < 0 && !(o.sol > 0.0005) && !o.stable) semValor = o; // o dinheiro chegou depois, noutra transação
    ops.push(o);
  }
  if (semValor) {
    // Assinaturas da carteira logo depois da venda (da mais nova para a mais antiga, até chegar na venda)
    let before, perto = [];
    for (let i = 0; i < 4; i++) {
      const l = await rpc('getSignaturesForAddress', [owner, { limit: 1000, until: semValor.sig, ...(before ? { before } : {}) }]) || [];
      perto.push(...l.filter((x) => !x.err && x.blockTime * 1000 >= semValor.at && x.blockTime * 1000 - semValor.at <= 60 * 60000));
      if (l.length < 1000) break;
      before = l[l.length - 1].signature;
    }
    for (const x of perto.reverse().slice(0, 25)) { const tx = await getTx(x.signature); await sleep(150); if (tx && !tx.meta?.err) { const r = parseIncoming(tx, owner, x.signature); if (r) ins.push(r); } }
  }
  return { ops, ins, motivo };
}

// 26/11 (pedido da Kerah): compras de uma carteira que ela segue (29/11: vendas também, para o Radar de carteiras). Na primeira vez só marca o ponto de partida
// (não traz o histórico antigo); depois traz as compras novas desde a última olhada
export async function getFollowedBuys(owner, lastSig, maxTx = 15, recentes = false) {
  if (!lastSig) { const s = await rpc('getSignaturesForAddress', [owner, { limit: 1 }]); return { buys: [], lastSig: s?.[0]?.signature || null }; }
  const r = await getWalletOps(owner, lastSig, maxTx, recentes, Date.now() - 2 * 3600000);
  return { buys: r.ops.filter((o) => o.tokens > 0 && o.sol < 0 && !IGNORE.has(o.mint)), sells: r.ops.filter((o) => o.tokens < 0 && o.sol > 0 && !IGNORE.has(o.mint)), lastSig: r.lastSig };
}

// Transações novas da Solana podem vir em versões mais recentes; pedimos a maior que o RPC aceitar
let txVersion = 1;
async function getTx(signature) {
  try {
    return await rpc('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: txVersion, commitment: 'confirmed' }], { naoNulo: true });
  } catch (e) {
    const m = /version \((\d+)\)/i.exec(e.message || '');
    if (m && Number(m[1]) > txVersion) { txVersion = Number(m[1]); return getTx(signature); }
    throw e;
  }
}

// Quanto SOL entrou ou saiu da TROCA em si (o mesmo número que a Phantom usa como custo):
// soma o que passou pela sua conta de SOL embrulhado, sem taxa de rede, gorjeta nem criação de contas.
export function swapSol(tx, owner) {
  const WSOL = 'So11111111111111111111111111111111111111112';
  const meta = tx.meta || {};
  const keys = (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey));
  const mine = new Set();
  for (const b of [...(meta.preTokenBalances || []), ...(meta.postTokenBalances || [])]) if (b.owner === owner && b.mint === WSOL && keys[b.accountIndex]) mine.add(keys[b.accountIndex]);
  const all = [...(tx.transaction?.message?.instructions || []), ...(meta.innerInstructions || []).flatMap((x) => x.instructions || [])];
  for (const ins of all) { const p = ins.parsed; if (p && /^initializeAccount/.test(p.type || '') && p.info?.mint === WSOL && p.info?.owner === owner) mine.add(p.info.account); }
  if (!mine.size) return null;
  let net = 0, moved = false;
  for (const ins of all) {
    const p = ins.parsed;
    if (!p || ins.program !== 'spl-token' || (p.type !== 'transfer' && p.type !== 'transferChecked')) continue;
    const amt = Number(p.info?.amount ?? p.info?.tokenAmount?.amount);
    if (!(amt > 0)) continue;
    if (mine.has(p.info.source)) { net -= amt; moved = true; }
    if (mine.has(p.info.destination)) { net += amt; moved = true; }
  }
  return moved && net !== 0 ? net / 1e9 : null;
}

export function parseOps(tx, owner, sig) {
  const meta = tx.meta || {};
  const keys = (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey));
  const i = keys.indexOf(owner);
  let sol = i >= 0 ? (Number(meta.postBalances?.[i] || 0) - Number(meta.preBalances?.[i] || 0)) / 1e9 : 0;
  const bal = (arr) => {
    const m = new Map();
    for (const b of arr || []) if (b.owner === owner) m.set(b.mint, (m.get(b.mint) || 0) + Number(b.uiTokenAmount?.uiAmount || 0));
    return m;
  };
  const pre = bal(meta.preTokenBalances), post = bal(meta.postTokenBalances);
  // A conta da moeda criada na 1ª compra (ou fechada ao vender tudo) mexe ~0,002 SOL de "aluguel" que volta depois.
  // Não é custo da moeda, então tiramos da conta (a Phantom faz o mesmo).
  const RENT = 0.00203928;
  const owned = (arr, mint) => (arr || []).some((b) => b.owner === owner && b.mint === mint);
  const deltas = [];
  let stable = 0;
  for (const mint of new Set([...pre.keys(), ...post.keys()])) {
    const d = (post.get(mint) || 0) - (pre.get(mint) || 0);
    if (Math.abs(d) < 1e-12) continue;
    if (mint === 'So11111111111111111111111111111111111111112') sol += d; // SOL embrulhado conta como SOL
    else if (STABLE.has(mint)) stable += d; // compra/venda paga em dólar (USDC/USDT)
    else if (!IGNORE.has(mint)) deltas.push([mint, d]);
  }
  // Rotas da Jupiter às vezes deixam "poeira" de outra moeda (ex.: 0,000000005 de uma ação tokenizada): ignora
  if (deltas.length > 1) { const big = Math.max(...deltas.map(([, d]) => Math.abs(d))); deltas.splice(0, deltas.length, ...deltas.filter(([, d]) => Math.abs(d) >= 1e-4 && Math.abs(d) >= big * 1e-6)); }
  // Só registramos troca simples (1 moeda contra SOL), que é o caso de compra/venda de memecoin
  if (deltas.length !== 1) return [];
  const mint = deltas[0][0];
  if (!owned(meta.preTokenBalances, mint) && owned(meta.postTokenBalances, mint)) sol += RENT; // abriu a conta
  if (owned(meta.preTokenBalances, mint) && !owned(meta.postTokenBalances, mint)) sol -= RENT; // fechou a conta
  if (i === 0) sol += Number(meta.fee || 0) / 1e9; // taxa de rede não é custo da moeda
  const sw = swapSol(tx, owner);
  // 29/11 (Freaky Nailong): na curva da pump.fun a troca é em SOL comum e o SOL embrulhado só paga a taxa da carteira/rota
  // (~1%). O Faro lia essa taxa como o valor da compra e a entrada ficava 100x mais barata (+10.000% falso). Só usa o
  // valor do SOL embrulhado quando ele é a maior parte do que saiu ou entrou
  if (sw != null && Math.sign(sw) === -Math.sign(deltas[0][1]) && Math.abs(sw) >= Math.abs(sol) * 0.5) sol = sw; // valor exato da troca, quando dá para ler
  const op = { sig, at: (tx.blockTime || 0) * 1000, mint, tokens: deltas[0][1], sol };
  if (Math.abs(stable) > 0.005) op.stable = stable; // vira SOL equivalente quando soubermos o preço do SOL daquele minuto
  return [op];
}

// SOL que entrou sem troca de moeda, numa transação assinada por OUTRA carteira. Acontece quando a Phantom vende por
// outra rota (ex.: OKX/CASH): a venda sai com ~0 SOL e o dinheiro chega minutos depois, noutra transação (17/11: Minnie).
export function parseIncoming(tx, owner, sig) {
  const meta = tx.meta || {};
  const keys = (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey));
  const i = keys.indexOf(owner); if (i < 0) return null;
  const moved = [...(meta.preTokenBalances || []), ...(meta.postTokenBalances || [])].some((b) => {
    if (b.owner !== owner) return false;
    const pre = (meta.preTokenBalances || []).find((x) => x.accountIndex === b.accountIndex), post = (meta.postTokenBalances || []).find((x) => x.accountIndex === b.accountIndex);
    return Math.abs(Number(post?.uiTokenAmount?.uiAmount || 0) - Number(pre?.uiTokenAmount?.uiAmount || 0)) > 1e-9;
  });
  if (moved) return null;
  const sol = (Number(meta.postBalances?.[i] || 0) - Number(meta.preBalances?.[i] || 0)) / 1e9;
  if (Math.abs(sol) < 0.001) return null;
  return { sig, at: (tx.blockTime || 0) * 1000, sol, by: keys[0] || '' , self: keys[0] === owner };
}

// Liga a venda que saiu com ~0 SOL ao dinheiro que chegou depois (até 15 min), de outra carteira.
// Entradas e saídas da mesma carteira no mesmo minuto que se anulam (empréstimo de taxa) não contam.
// 20/11: a venda pode sair com um pouco de SOL negativo (aluguel da conta de CASH aberta na hora, caso GTA6IRL: -0,0015)
// e o pagamento pode chegar até ~1h depois (OGTA: 53 min). Para não confundir com depósito (0,203 SOL às 23:59 de 18/11,
// pela mesma carteira de pagamento), o valor tem de ser no máximo 5x o SOL gasto nas compras dessa moeda.
export function linkDelayedProceeds(ops, ins) {
  const real = (ins || []).filter((r) => !r.self && r.sol > 0 && !(ins || []).some((x) => x !== r && x.by === r.by && Math.abs(x.at - r.at) < 90000 && Math.abs(x.sol + r.sol) < 0.004));
  const used = new Set((ops || []).filter((o) => o.linkSig).map((o) => o.linkSig));
  let n = 0;
  for (const o of [...(ops || [])].sort((a, b) => a.at - b.at)) {
    if (!(o.tokens < 0) || o.linkSig || o.sol > 0.0005 || o.sol < -0.003) continue;
    const spent = (ops || []).filter((x) => x.mint === o.mint && x.tokens > 0 && x.at <= o.at && o.at - x.at < 2 * 86400000).reduce((a, x) => a - Math.min(0, x.sol), 0);
    const r = real.filter((x) => !used.has(x.sig) && x.at >= o.at && x.at - o.at <= 60 * 60000 && (!(spent > 0) || x.sol <= spent * 5)).sort((a, b) => a.at - b.at)[0];
    if (!r) continue;
    o.sol = r.sol; o.linkSig = r.sig; used.add(r.sig); n++;
  }
  return n;
}

// Preço em dólar de um par num minuto exato do passado (GeckoTerminal). Para o SOL, use SOL_POOL.
export const SOL_POOL = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2'; // SOL/USDC, o par mais líquido
export async function getPriceAt(pairAddress, atMs) {
  const before = Math.floor(atMs / 1000) + 60;
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pairAddress}/ohlcv/minute?aggregate=1&before_timestamp=${before}&limit=1&currency=usd`;
  const j = await getJson(url, { headers: { accept: 'application/json;version=20230302' }, retries: 1 });
  const c = j?.data?.attributes?.ohlcv_list?.[0];
  if (!c || Math.abs(c[0] * 1000 - atMs) > 3 * 3600000) return null; // sem vela perto daquele horário
  const v = Number(c[4]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

// Velas de 5 minutos das últimas ~6h (GeckoTerminal, grátis, sem chave)
// Velas de 5 min: primeiro a Jupiter (por moeda, junta todos os pools), depois o GeckoTerminal (por pool)
export async function getCandlesFor(mint, pairAddress) {
  try {
    const r = await fetch(`https://datapi.jup.ag/v2/charts/${mint}?interval=5_MINUTE&to=${Date.now()}&candles=72&type=price&quote=usd`, { signal: AbortSignal.timeout(10000) });
    if (r.ok) {
      const list = ((await r.json())?.candles || []).map((c) => [c.time * 1000, +c.open, +c.high, +c.low, +c.close, Math.round(+c.volume || 0)]).filter((c) => c.every(Number.isFinite)).sort((a, b) => a[0] - b[0]);
      if (list.length && Date.now() - list[list.length - 1][0] < 40 * 60000) { list.src = 'jup'; return list; }
    }
  } catch {}
  if (!pairAddress) return [];
  const g = await getCandles(pairAddress); g.src = 'gecko'; return g; // só aqui vale a pausa do GeckoTerminal
}

// Maior preço da moeda desde o lançamento (velas de 15 min, até ~5 dias). Usado pela trava "pico já passou"
export async function getPeak(mint) {
  try {
    const r = await fetch(`https://datapi.jup.ag/v2/charts/${mint}?interval=15_MINUTE&to=${Date.now()}&candles=500&type=price&quote=usd`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    let best = null;
    for (const c of (await r.json())?.candles || []) { const h = +c.high; if (Number.isFinite(h) && h > 0 && (!best || h > best.px)) best = { px: h, at: c.time * 1000 }; }
    return best;
  } catch { return null; }
}

export async function getCandles(pairAddress) {
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pairAddress}/ohlcv/minute?aggregate=5&limit=72&currency=usd`;
  const j = await getJson(url, { headers: { accept: 'application/json;version=20230302' }, retries: 1 });
  const list = j?.data?.attributes?.ohlcv_list || [];
  // vem do mais novo para o mais antigo: [timestamp(s), open, high, low, close, volume]
  return list
    .map((c) => [c[0] * 1000, +c[1], +c[2], +c[3], +c[4], Math.round(+c[5])])
    .filter((c) => c.every(Number.isFinite))
    .sort((a, b) => a[0] - b[0]);
}

// 30/11: transações recentes do pool (para achar volume de robô): valor em dólar, compra ou venda e carteira
export async function getTrades(pairAddress) {
  // 06/12: as negociações de um par ficam guardadas 30 s e servem às três partes do robô (sem consultar de novo)
  const arq = _path.join(GT_CACHE, `${pairAddress}.json`);
  try { const st = await _stat(arq); if (Date.now() - st.mtimeMs < 30000) return JSON.parse(await _readFile(arq, 'utf8')); } catch { /* sem cache */ }
  const out = await getTradesGT(pairAddress);
  try { await _mkdir(GT_CACHE, { recursive: true }); const tmp = `${arq}.${process.pid}.tmp`; await _writeFile(tmp, JSON.stringify(out)); await _rename(tmp, arq); } catch { /* sem cache */ }
  return out;
}
async function getTradesGT(pairAddress) {
  const j = await getJson(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${pairAddress}/trades`, { headers: { accept: 'application/json;version=20230302' }, retries: 1 });
  return (j?.data || []).map((d) => d?.attributes || {}).map((a) => ({ usd: Number(a.volume_in_usd), kind: a.kind, from: a.tx_from_address || '', at: Date.parse(a.block_timestamp) || 0 }));
}

// Preço do SOL em dólar agora (para registrar o valor de cada compra no momento em que ela acontece)
export async function getSolUsd() {
  const pairs = await getJson(`${DEX}/tokens/v1/solana/So11111111111111111111111111111111111111112`);
  const usdc = (pairs || []).filter((p) => ['USDC', 'USDT'].includes(p?.quoteToken?.symbol) && p?.baseToken?.address === 'So11111111111111111111111111111111111111112');
  const best = (usdc.length ? usdc : pairs || []).sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0))[0];
  const v = Number(best?.priceUsd);
  return Number.isFinite(v) && v > 0 ? v : null;
}
// 30/11: quanto de uma moeda uma carteira tem agora (lista negra: o dono grande zerou no despejo?)
export async function getSaldoMoeda(owner, mint) {
  const r = await rpc('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'jsonParsed' }]);
  return (r?.value || []).reduce((a, c) => a + Number(c.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0), 0);
}
// 24/12: quanto o dev segura agora (% da moeda), direto da blockchain. Usada nas moedas das carteiras seguidas, que não passam pelo RugCheck
export async function getFatiaDev(dev, mint) {
  const [saldo, sup] = await Promise.all([getSaldoMoeda(dev, mint), rpc('getTokenSupply', [mint])]);
  const total = Number(sup?.value?.uiAmountString ?? sup?.value?.uiAmount);
  return total > 0 ? +(saldo / total * 100).toFixed(2) : null;
}
export { registrarGolpistas, lerGolpistas } from './manual.mjs';
export { lerReprovadas, atualizarPainel, lerSegurar, definirSegurar, lerSeguidas, incluirSeguidas, lerAnalisar, lerBusca, lerAcomp, lerFavs } from './manual.mjs';

// 28/11 (pedido da Kerah): checagem própria, usada quando o RugCheck está fora do ar. Lê direto da blockchain
// mint/freeze, maiores holders (com o dono de cada conta) e taxa escondida (token-2022). NÃO tem: insiders,
// histórico completo do dev e nota de risco. Devolve no mesmo formato do RugCheck (com _proprio: true)
// 18/12 (pedido da Kerah, caso Donut): também quando o RugCheck RESPONDE com o relatório vazio (moeda que ele ainda não
// indexou), e SÓ nesses dois casos. Ganhou, cada dado com a sua origem em _fontes (o painel mostra de onde veio):
//   - curva da pump.fun (conta da bonding curve, pela RPC): criador e SOL que está na curva;
//   - pool da PumpSwap (conta da pool, pela RPC): criador e queima do LP conferida (supply do LP mint), em vez de
//     assumir 100% (pool que não deu para ler fica "sem confirmação", não "queimada");
//   - Jupiter (tokens/v2/search, chave JUPITER_API_KEY): total de holders, fatia do dev e quantas moedas ele criou.
const BURN = '1nc1nerator11111111111111111111111111111111';
const PUMP_PROG = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58(bytes) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let out = ''; while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = '1' + out; }
  return out;
}
const chaveEm = (buf, off) => (buf.length >= off + 32 ? b58(buf.subarray(off, off + 32)) : null);
const u64Em = (buf, off) => (buf.length >= off + 8 ? Number(buf.readBigUInt64LE(off)) : null);
// Conta da bonding curve da pump.fun: 8 (discriminador) + 5 x u64 (reservas virtuais/reais e supply) + bool (completa) + creator
export function lerCurva(buf) {
  if (!buf || buf.length < 49) return null;
  return { solReal: u64Em(buf, 32) / 1e9, completa: buf[48] === 1, criador: chaveEm(buf, 49) };
}
// Conta da pool da PumpSwap (repr packed): 8 + bump u8 + index u16 + creator, base_mint, quote_mint, lp_mint,
// cofre base, cofre quote (32 cada) + lp_supply u64 + coin_creator (o criador da moeda na pump.fun)
export function lerPool(buf) {
  if (!buf || buf.length < 211) return null;
  return { baseMint: chaveEm(buf, 43), quoteMint: chaveEm(buf, 75), lpMint: chaveEm(buf, 107), cofreBase: chaveEm(buf, 139), cofreQuote: chaveEm(buf, 171),
    lpSupply: u64Em(buf, 203), criador: buf.length >= 243 ? chaveEm(buf, 211) : null };
}
// Queima do LP em %: o lp_supply da pool guarda o total emitido; o que sobrou no LP mint é o que NÃO foi queimado
export function lpQueimadaPct(lpSupplyPool, lpMintSupply) {
  if (!(lpSupplyPool > 0) || !Number.isFinite(lpMintSupply) || lpMintSupply < 0) return null;
  return Math.max(0, Math.min(100, (1 - lpMintSupply / lpSupplyPool) * 100));
}
const dadosConta = (acc) => (acc?.data?.[0] ? Buffer.from(acc.data[0], 'base64') : null);
const _curvaEnd = new Map();
async function enderecoCurva(mint) {
  if (_curvaEnd.has(mint)) return _curvaEnd.get(mint);
  let end = null;
  try { const { PublicKey } = await import('@solana/web3.js'); end = PublicKey.findProgramAddressSync([Buffer.from('bonding-curve'), new PublicKey(mint).toBuffer()], new PublicKey(PUMP_PROG))[0].toBase58(); } catch { /* biblioteca ausente */ }
  _curvaEnd.set(mint, end);
  return end;
}
// 30/12 23:20 (Kerah: "e se a Jupiter cair?"): preço da moeda em SOL lido direto da blockchain, sem Jupiter nem DexScreener. Na curva da pump.fun sai das
// reservas virtuais; na PumpSwap, da divisão dos dois cofres da pool. Só par com SOL. null = não deu para ler
const AMM_PROG = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', WSOL = 'So11111111111111111111111111111111111111112', _poolEnd = new Map();
async function enderecoPool(mint) {
  if (_poolEnd.has(mint)) return _poolEnd.get(mint); let end = null;
  try { const { PublicKey: K } = await import('@solana/web3.js'), m = new K(mint).toBuffer(), dono = K.findProgramAddressSync([Buffer.from('pool-authority'), m], new K(PUMP_PROG))[0]; end = K.findProgramAddressSync([Buffer.from('pool'), Buffer.from([0, 0]), dono.toBuffer(), m, new K(WSOL).toBuffer()], new K(AMM_PROG))[0].toBase58(); } catch { /* biblioteca ausente */ }
  _poolEnd.set(mint, end); return end;
}
export function precoCurva(buf) { if (!buf || buf.length < 49 || buf[48] === 1) return null; const tk = u64Em(buf, 8), sol = u64Em(buf, 16); return tk > 0 && sol > 0 ? (sol / 1e9) / (tk / 1e6) : null; }
export function precoCofres(base, quote, dec = 6) { const b = u64Em(base || Buffer.alloc(0), 64), q = u64Em(quote || Buffer.alloc(0), 64); return b > 0 && q > 0 ? (q / 1e9) / (b / 10 ** dec) : null; }
export async function precoNaRede(mint) {
  const c = await enderecoCurva(mint), p = await enderecoPool(mint); if (!c || !p) return null;
  const r = await rpc('getMultipleAccounts', [[c, p], { encoding: 'base64' }]), cur = precoCurva(dadosConta(r?.value?.[0])); if (cur) return cur;
  const P = lerPool(dadosConta(r?.value?.[1])); if (!P?.cofreBase || P.baseMint !== mint || P.quoteMint !== WSOL) return null;
  const v = await rpc('getMultipleAccounts', [[P.cofreBase, P.cofreQuote], { encoding: 'base64' }]); return precoCofres(dadosConta(v?.value?.[0]), dadosConta(v?.value?.[1]));
}
const _jup = new Map(); // mint -> { at, d }
export async function jupiterToken(mint) {
  const key = (process.env.JUPITER_API_KEY || '').trim(); if (!key) return null;
  const c = _jup.get(mint); if (c && Date.now() - c.at < 5 * 60000) return c.d;
  const j = await getJson(`https://api.jup.ag/tokens/v2/search?query=${mint}`, { headers: { 'x-api-key': key }, timeoutMs: 8000, retries: 0 });
  const d = (Array.isArray(j) ? j : []).find((x) => x?.id === mint) || null;
  _jup.set(mint, { at: Date.now(), d });
  return d;
}
export async function getOwnRugReport(mint, { pairAddress = null, dexId = null } = {}) {
  const acc = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
  const info = acc?.value?.data?.parsed?.info;
  if (!info) throw new Error('contrato da moeda não encontrado na blockchain');
  const dec = Number(info.decimals) || 0, supply = Number(info.supply) / 10 ** dec;
  if (!(supply > 0)) throw new Error('supply zerado');
  const fontes = { mint: 'Blockchain', holders: 'Blockchain' };
  const fee = (info.extensions || []).find((e) => e.extension === 'transferFeeConfig')?.state?.newerTransferFee?.transferFeeBasisPoints;
  const big = (await rpc('getTokenLargestAccounts', [mint]))?.value || [];
  const addrs = big.slice(0, 20).map((b) => b.address);
  const accs = addrs.length ? (await rpc('getMultipleAccounts', [addrs, { encoding: 'jsonParsed' }]))?.value || [] : [];
  const topHolders = big.slice(0, 20).map((b, i) => ({ address: b.address, owner: accs[i]?.data?.parsed?.info?.owner || null, pct: (Number(b.uiAmount) || 0) / supply * 100, insider: false }));
  const knownAccounts = { [BURN]: { type: 'LOCKER' } };
  if (pairAddress) knownAccounts[pairAddress] = { type: 'AMM' };
  let creator = null, lpLockedPct = null, curva = null;
  // Curva da pump.fun (moeda ainda não migrada, ou para achar o criador)
  if (dexId === 'pumpfun' || /pump$/.test(mint)) {
    try {
      const end = (await enderecoCurva(mint)) || (dexId === 'pumpfun' ? pairAddress : null);
      if (end) {
        const c = lerCurva(dadosConta((await rpc('getAccountInfo', [end, { encoding: 'base64' }]))?.value));
        if (c) { curva = c; knownAccounts[end] = { type: 'AMM' }; if (c.criador) { creator = c.criador; fontes.creator = 'Blockchain'; } if (c.completa && !pairAddress) { pairAddress = await enderecoPool(mint); if (pairAddress) { dexId = 'pumpswap'; knownAccounts[pairAddress] = { type: 'AMM' }; } } }
      }
    } catch { /* curva indisponível */ }
  }
  // Pool da PumpSwap: criador e queima do LP conferida
  if (dexId === 'pumpswap' && pairAddress) {
    try {
      const p = lerPool(dadosConta((await rpc('getAccountInfo', [pairAddress, { encoding: 'base64' }]))?.value));
      if (p && p.baseMint === mint) {
        for (const k of [p.cofreBase, p.cofreQuote]) if (k) knownAccounts[k] = { type: 'AMM' };
        if (!creator && p.criador && p.criador !== '11111111111111111111111111111111') { creator = p.criador; fontes.creator = 'Blockchain'; }
        const sup = Number((await rpc('getTokenSupply', [p.lpMint]))?.value?.amount);
        lpLockedPct = lpQueimadaPct(p.lpSupply, sup);
        if (lpLockedPct != null) fontes.lp = 'Blockchain';
      }
    } catch { /* pool indisponível: liquidez fica sem confirmação */ }
  }
  if (!creator) {
    try { const j = await getJson(`https://frontend-api-v3.pump.fun/coins/${mint}`, { timeoutMs: 6000, retries: 0 }); creator = j?.creator || null; if (creator) fontes.creator = 'pump.fun'; } catch {}
  }
  // Jupiter: total de holders, fatia do dev, moedas que o dev criou
  let jup = null; try { jup = await jupiterToken(mint); } catch { jup = null; }
  if (!creator && jup?.dev) { creator = jup.dev; fontes.creator = 'Jupiter'; }
  const totalHolders = Number.isFinite(Number(jup?.holderCount)) && Number(jup.holderCount) > 0 ? Number(jup.holderCount) : null;
  if (totalHolders != null) fontes.totalHolders = 'Jupiter';
  let devPct = null;
  if (creator && jup?.dev === creator && Number.isFinite(Number(jup?.audit?.devBalancePercentage))) { devPct = Number(jup.audit.devBalancePercentage); fontes.devPct = 'Jupiter'; }
  else if (creator) { try { devPct = (await getSaldoMoeda(creator, mint)) / supply * 100; fontes.devPct = 'Blockchain'; } catch { devPct = null; } }
  const devMints = Number.isFinite(Number(jup?.audit?.devMints)) && jup?.dev === creator ? Number(jup.audit.devMints) : null;
  if (devMints != null) fontes.devMints = 'Jupiter';
  return {
    _proprio: true, _fontes: fontes, _devPct: devPct, _devMints: devMints,
    _curva: curva ? { solReal: curva.solReal, completa: curva.completa } : null,
    mintAuthority: info.mintAuthority || null, freezeAuthority: info.freezeAuthority || null,
    topHolders, markets: pairAddress ? [{ pubkey: pairAddress }] : [], knownAccounts, creator, token: { decimals: dec, supply: Number(info.supply) },
    lpLockedPct, transferFee: { pct: fee ? fee / 100 : 0 }, totalHolders, score_normalised: null, risks: [],
  };
}

// 30/11 (caso RSI): quando a curva da pump.fun nasceu e quando a moeda migrou (segundos entre os dois)
export async function getLaunch(mint) {
  const pairs = await getJson(`${DEX}/token-pairs/v1/solana/${mint}`, { retries: 1 });
  const curva = (pairs || []).find((p) => p.dexId === 'pumpfun' && /^W?SOL$/i.test(p.quoteToken?.symbol || '') && p.baseToken?.address === mint);
  const pool = (pairs || []).filter((p) => p.dexId === 'pumpswap' && p.baseToken?.address === mint).sort((a, b) => (a.pairCreatedAt || 0) - (b.pairCreatedAt || 0))[0];
  if (!curva?.pairCreatedAt || !pool?.pairCreatedAt) return null;
  return { curvaAt: curva.pairCreatedAt, migrouAt: pool.pairCreatedAt, seg: Math.round((pool.pairCreatedAt - curva.pairCreatedAt) / 1000) };
}

// 30/11 (pedido da Kerah, caso RSI): investigação de um despejo. Só lê a blockchain (nada é assinado nem enviado).
// 1) o lançamento: quantos compraram na curva da pump.fun no primeiro minuto e em quanto tempo ela completou
// 2) os maiores donos da moeda (foto do RugCheck): quanto cada um tem agora, quando entrou e quem mandou o SOL dele
// 3) o dev: quanto tem agora
export async function investigarDump(mint, log = () => {}, donosAntes = null) {
  let chamadas = 0;
  const call = async (m, p) => {
    if (++chamadas > 160) throw new Error('limite de consultas da investigação');
    await sleep(150);
    try { return await rpc(m, p); } catch (e) { if (e.rateLimited) { await sleep(2000); return rpc(m, p); } throw e; }
  };
  const tx = (sig) => call('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
  const hora = (s) => new Date(s * 1000).toISOString().slice(11, 19);
  const curto = (a) => `${a.slice(0, 4)}..${a.slice(-4)}`;
  const out = [];
  const pairs = await getJson(`${DEX}/token-pairs/v1/solana/${mint}`).catch(() => []);
  const curva = (pairs || []).find((p) => p.dexId === 'pumpfun' && p.quoteToken?.symbol === 'SOL');
  const pool = (pairs || []).filter((p) => p.dexId !== 'pumpfun').sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  const sym = pool?.baseToken?.symbol || curva?.baseToken?.symbol || mint.slice(0, 6);
  if (curva && pool) out.push(`curva criada ${new Date(curva.pairCreatedAt).toISOString().slice(11, 19)} UTC, migrou ${new Date(pool.pairCreatedAt).toISOString().slice(11, 19)} UTC (${Math.round((pool.pairCreatedAt - curva.pairCreatedAt) / 1000)} s para completar a curva)`);
  // 1) primeiras compras na curva
  const primeiros = new Map();
  if (curva?.pairAddress) {
    let sigs = await call('getSignaturesForAddress', [curva.pairAddress, { limit: 1000 }]);
    sigs = (sigs || []).filter((s) => !s.err).sort((a, b) => a.slot - b.slot);
    const t0 = sigs[0]?.blockTime || 0, s0 = sigs[0]?.slot || 0;
    const min1 = sigs.filter((s) => s.blockTime - t0 <= 60);
    out.push(`curva: ${sigs.length} transações, ${min1.length} no primeiro minuto, ${sigs.filter((s) => s.slot === s0).length} no mesmo bloco da criação`);
    for (const s of min1.slice(0, 60)) {
      const t = await tx(s.signature).catch(() => null); if (!t) continue;
      const signer = t.transaction?.message?.accountKeys?.find((k) => k.signer)?.pubkey;
      const pre = (t.meta?.preTokenBalances || []).filter((b) => b.mint === mint && b.owner === signer).reduce((a, b) => a + Number(b.uiTokenAmount?.uiAmount || 0), 0);
      const pos = (t.meta?.postTokenBalances || []).filter((b) => b.mint === mint && b.owner === signer).reduce((a, b) => a + Number(b.uiTokenAmount?.uiAmount || 0), 0);
      if (signer && pos - pre > 0) primeiros.set(signer, (primeiros.get(signer) || 0) + pos - pre);
    }
    const tot = [...primeiros.values()].reduce((a, b) => a + b, 0);
    out.push(`primeiro minuto: ${primeiros.size} carteiras compraram ${(tot / 1e7).toFixed(1)}% do total (1 bilhão)`);
  }
  // 2) maiores donos (foto do RugCheck)
  const rep = await getRugReport(mint).catch(() => null);
  const supply = Number(rep?.token?.supply || 0) / 10 ** Number(rep?.token?.decimals || 6) || 1e9;
  const creator = rep?.creator || '';
  // donosAntes: foto antiga dos maiores donos (antes do despejo), quando a do RugCheck de agora já é depois dele
  const donos = donosAntes || (rep?.topHolders || []).filter((h) => h.owner && h.owner !== pool?.pairAddress).slice(0, 15);
  // quando o dev vendeu: as últimas transações dele
  if (creator) {
    const cs = await call('getSignaturesForAddress', [creator, { limit: 30 }]).catch(() => []);
    const ok = (cs || []).filter((x) => !x.err);
    if (ok.length) out.push(`dev ${curto(creator)}: ${ok.length} transações recentes, de ${hora(ok.at(-1).blockTime)} a ${hora(ok[0].blockTime)} UTC`);
    for (const x of ok.slice(0, 6)) {
      const t = await tx(x.signature).catch(() => null); if (!t) continue;
      const i0 = t.transaction?.message?.accountKeys?.findIndex((k) => k.pubkey === creator);
      const dSol = i0 >= 0 ? (t.meta.postBalances[i0] - t.meta.preBalances[i0]) / 1e9 : 0;
      const tok = (b) => (b || []).filter((y) => y.mint === mint && y.owner === creator).reduce((a, y) => a + Number(y.uiTokenAmount?.uiAmount || 0), 0);
      const dTok = tok(t.meta?.postTokenBalances) - tok(t.meta?.preTokenBalances);
      if (dTok || Math.abs(dSol) > 0.01) out.push(`dev ${hora(x.blockTime)} UTC: ${dTok ? `${dTok > 0 ? '+' : ''}${(dTok / supply * 100).toFixed(2)}% da moeda` : 'sem a moeda'}, ${dSol >= 0 ? '+' : ''}${dSol.toFixed(2)} SOL`);
    }
  }
  const funders = new Map();
  let vendeuTudo = 0;
  for (const h of donos) {
    const contas = await call('getTokenAccountsByOwner', [h.owner, { mint }, { encoding: 'jsonParsed' }]).catch(() => null);
    const agora = (contas?.value || []).reduce((a, c) => a + Number(c.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0), 0);
    let sigs = await call('getSignaturesForAddress', [h.owner, { limit: 1000 }]).catch(() => []);
    const velha = (sigs || []).at(-1);
    let funder = '?', idade = '';
    if (velha) {
      idade = `primeira transação ${new Date(velha.blockTime * 1000).toISOString().slice(0, 16).replace('T', ' ')}${sigs.length >= 1000 ? '+' : ''} (${sigs.length >= 1000 ? 'carteira antiga' : `${sigs.length} transações`})`;
      const t = await tx(velha.signature).catch(() => null);
      const ins = [...(t?.transaction?.message?.instructions || []), ...(t?.meta?.innerInstructions || []).flatMap((x) => x.instructions || [])];
      const tr = ins.find((i) => i.program === 'system' && i.parsed?.type === 'transfer' && i.parsed?.info?.destination === h.owner);
      if (tr) funder = tr.parsed.info.source;
    }
    if (funder !== '?') funders.set(funder, [...(funders.get(funder) || []), h.owner]);
    if (agora < Number(h.uiAmount ?? h.amount / 10 ** Number(h.decimals || 6)) * 0.05) vendeuTudo++;
    out.push(`${curto(h.owner)}${h.owner === creator ? ' (DEV)' : ''}: tinha ${h.pct.toFixed(2)}%, agora ${((agora / supply) * 100).toFixed(2)}%${primeiros.has(h.owner) ? ' - comprou no 1º minuto' : ''} - ${idade} - SOL veio de ${funder === '?' ? '?' : curto(funder)}`);
  }
  out.push(`dos ${donos.length} maiores donos, ${vendeuTudo} venderam tudo`);
  const comum = [...funders.entries()].filter(([, l]) => l.length > 1);
  out.push(comum.length ? `mesma origem do SOL: ${comum.map(([f, l]) => `${curto(f)} abasteceu ${l.length} donos`).join('; ')}` : 'nenhuma origem de SOL em comum entre os maiores donos');
  if (creator && !donos.some((h) => h.owner === creator)) {
    const c = await call('getTokenAccountsByOwner', [creator, { mint }, { encoding: 'jsonParsed' }]).catch(() => null);
    const agora = (c?.value || []).reduce((a, x) => a + Number(x.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0), 0);
    out.push(`dev ${curto(creator)}: agora ${((agora / supply) * 100).toFixed(2)}%`);
  }
  for (const l of out) log(`INVESTIGAÇÃO ${sym}: ${l}`);
  return { at: Date.now(), mint, sym, linhas: out, consultas: chamadas };
}

// 30/11 (pedido da Kerah, caso PUMPCAT): quem vendeu numa queda lenta. Para cada dono grande de uma foto antiga:
// quando a conta dele recebeu a moeda pela 1ª vez, quando mexeu pela última, quanto tem agora e quem mandou o SOL.
// E o dev: o que fez com a moeda nas primeiras horas. Só leitura
export async function investigarDonos(mint, sym, donos, log = () => {}) {
  let chamadas = 0;
  const call = async (m, p) => {
    if (++chamadas > 170) throw new Error('limite de consultas da investigação');
    await sleep(150);
    try { return await rpc(m, p); } catch (e) { if (e.rateLimited) { await sleep(2000); return rpc(m, p); } throw e; }
  };
  const tx = (sig) => call('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]);
  const hora = (s) => new Date((s - 3 * 3600) * 1000).toISOString().slice(11, 16); // horário de Brasília
  const curto = (a) => `${a.slice(0, 4)}..${a.slice(-4)}`;
  const out = [];
  const funders = new Map(); let zerou = 0, totPct = 0, totVend = 0;
  for (const h of donos) {
    let agora = 0;
    try { const b = await call('getTokenAccountBalance', [h.address]); agora = Number(b?.value?.uiAmount || 0); } catch { agora = 0; }
    const sigs = (await call('getSignaturesForAddress', [h.address, { limit: 1000 }]).catch(() => [])) || [];
    const ok = sigs.filter((s) => !s.err);
    const ent = ok.at(-1)?.blockTime, ult = ok[0]?.blockTime;
    let funder = '?';
    const os = (await call('getSignaturesForAddress', [h.owner, { limit: 1000 }]).catch(() => [])) || [];
    const velha = os.at(-1);
    if (velha) {
      const t = await tx(velha.signature).catch(() => null);
      const ins = [...(t?.transaction?.message?.instructions || []), ...(t?.meta?.innerInstructions || []).flatMap((x) => x.instructions || [])];
      const tr = ins.find((i) => i.program === 'system' && i.parsed?.type === 'transfer' && i.parsed?.info?.destination === h.owner);
      if (tr) funder = tr.parsed.info.source;
    }
    const nasc = velha ? `carteira ${os.length >= 1000 ? 'antiga (1000+ transações)' : `com ${os.length} transações, a 1ª em ${new Date((velha.blockTime - 3 * 3600) * 1000).toISOString().slice(5, 16).replace('T', ' ')}`}` : 'carteira ?';
    if (funder !== '?') funders.set(funder, [...(funders.get(funder) || []), h.owner]);
    const vendeu = h.ui > 0 ? Math.max(0, 1 - agora / h.ui) : 0;
    totPct += h.pct; totVend += h.pct * vendeu; if (vendeu >= 0.95) zerou++;
    out.push(`${curto(h.owner)} tinha ${h.pct.toFixed(2)}%: ${vendeu >= 0.95 ? 'VENDEU TUDO' : vendeu > 0.05 ? `vendeu ${Math.round(vendeu * 100)}%` : 'segura'} - entrou ${ent ? hora(ent) : '?'}, último movimento ${ult ? hora(ult) : '?'} (${ok.length} movimentos) - ${nasc} - SOL de ${funder === '?' ? '?' : curto(funder)}`);
  }
  out.push(`resumo: ${zerou} de ${donos.length} donos grandes zeraram; eles tinham ${totPct.toFixed(1)}% e venderam ${totVend.toFixed(1)}% do total`);
  const comum = [...funders.entries()].filter(([, l]) => l.length > 1);
  out.push(comum.length ? `mesma origem do SOL: ${comum.map(([f, l]) => `${curto(f)} abasteceu ${l.length} donos`).join('; ')}` : 'nenhuma origem de SOL em comum entre os donos grandes');
  // dev: transações com a moeda
  const rep = await getRugReport(mint).catch(() => null);
  const creator = rep?.creator;
  if (creator) {
    const cs = ((await call('getSignaturesForAddress', [creator, { limit: 200 }]).catch(() => [])) || []).filter((x) => !x.err);
    let n = 0;
    for (const x of [...cs].reverse()) {
      if (n >= 10) break;
      const t = await tx(x.signature).catch(() => null); if (!t) continue;
      const tok = (b) => (b || []).filter((y) => y.mint === mint && y.owner === creator).reduce((a, y) => a + Number(y.uiTokenAmount?.uiAmount || 0), 0);
      const dTok = tok(t.meta?.postTokenBalances) - tok(t.meta?.preTokenBalances);
      const i0 = t.transaction?.message?.accountKeys?.findIndex((k) => k.pubkey === creator);
      const dSol = i0 >= 0 ? (t.meta.postBalances[i0] - t.meta.preBalances[i0]) / 1e9 : 0;
      if (!dTok && Math.abs(dSol) < 0.05) continue;
      n++;
      out.push(`dev ${curto(creator)} ${hora(x.blockTime)}: ${dTok ? `${dTok > 0 ? 'recebeu' : 'saiu'} ${(Math.abs(dTok) / 9631114.5).toFixed(2)}% da moeda` : 'sem a moeda'}, ${dSol >= 0 ? '+' : ''}${dSol.toFixed(2)} SOL`);
    }
    out.push(`dev: ${cs.length} transações no total olhado`);
  }
  for (const l of out) log(`INVESTIGAÇÃO ${sym}: ${l}`);
  return { at: Date.now(), mint, sym, linhas: out, consultas: chamadas };
}

// 30/11 (pedido da Kerah): raio-x de uma moeda que ela tem. Pega os maiores donos de agora no RugCheck (fora pools)
// e roda a investigação dos donos: quando entraram, quanto mexeram, idade da carteira, origem do SOL, o que o dev fez
export async function raioX(mint, sym, log = () => {}, n = 10) {
  const rep = await getRugReport(mint);
  const pools = new Set((rep?.markets || []).flatMap((m) => [m.pubkey, m.liquidityAAccount, m.liquidityBAccount]).filter(Boolean));
  for (const [a, i] of Object.entries(rep?.knownAccounts || {})) if (/AMM|LOCKER/i.test(i?.type || '')) pools.add(a);
  const donos = (rep?.topHolders || []).filter((h) => h.owner && !pools.has(h.owner) && !pools.has(h.address))
    .slice(0, n).map((h) => ({ address: h.address, owner: h.owner, pct: Number(h.pct) || 0, ui: Number(h.uiAmount) || 0 }));
  return investigarDonos(mint, sym, donos, log);
}

// 30/11 (pedido da Kerah): raio-x dos donos virou regra do Radar. Só leitura (~15 a 30 consultas por moeda).
// Os 10 maiores donos (fora pools): carteira-robô (1.000+ transações), carteira nova (menos de 3 dias), quem mandou o
// SOL das carteiras novas (origem comum = compra combinada; corretora não conta), insiders, liquidez sem trava
const RX_CORRETORA = new Map();
// 10/12 (Kerah, caso cryptoshekel: 69% do supply espalhado em dezenas de carteiras pequenas, vendido por uma pessoa só
// em 3 s): olha os 20 maiores donos (antes 10) e as redes de carteiras ligadas do RugCheck. O que não muda de uma
// checagem para outra (idade da carteira, quem mandou o SOL) fica guardado em cache, para a recheca a cada poucos
// minutos gastar pouco
export async function raioXDados(mint, { n = 20, cache = null, lote = 1 } = {}) { // lote = donos lidos ao mesmo tempo (4 na hora da compra, para caber no minuto)
  let calls = 0;
  const call = async (m, p) => { calls++; await sleep(120); try { return await rpc(m, p); } catch (e) { if (e.rateLimited) { await sleep(1500); return rpc(m, p); } throw e; } };
  const rep = await relatorioDonos(mint); // 30/12: sem o RugCheck, os donos vêm da blockchain
  if (!rep || !Array.isArray(rep.topHolders)) throw new Error('RugCheck sem resposta');
  const dec = Number(rep.token?.decimals ?? 6), supplyRaw = Number(rep.token?.supply || 0), supply = supplyRaw / 10 ** dec || 1e9;
  const pools = new Set();
  for (const mk of rep.markets || []) for (const k of ['pubkey', 'liquidityAAccount', 'liquidityBAccount', 'liquidityA', 'liquidityB']) if (typeof mk?.[k] === 'string') pools.add(mk[k]);
  for (const [a, i] of Object.entries(rep.knownAccounts || {})) if (/AMM|LOCKER/i.test(String(i?.type || ''))) pools.add(a);
  const top = rep.topHolders.filter((h) => h?.owner && !pools.has(h.owner) && !pools.has(h.address)).slice(0, n);
  const agoraS = Date.now() / 1000, donos = [];
  const umDono = async (h) => {
    const c = cache?.[h.owner];
    if (c && Date.now() - c.at < 24 * 3600000) {
      if (c.ativa && (Number(h.pct) || 0) >= 20) return;
      donos.push({ owner: h.owner, conta: h.address, pct: Number(h.pct) || 0, ui: Number(h.uiAmount) || 0, ativa: c.ativa, nTx: c.nTx, idadeH: c.idadeH != null ? Math.round((c.idadeH + (Date.now() - c.at) / 3600000) * 10) / 10 : null, funder: c.funder });
      return;
    }
    const sigs = await call('getSignaturesForAddress', [h.owner, { limit: 1000 }]).catch(() => null);
    const n = sigs?.length || 0, ativa = n >= 1000;
    let idadeH = null, funder = null;
    if (sigs && n && !ativa) {
      const velha = sigs[n - 1]; idadeH = Math.round((agoraS - (velha.blockTime || agoraS)) / 360) / 10;
      const t = await call('getTransaction', [velha.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]).catch(() => null);
      const ins = [...(t?.transaction?.message?.instructions || []), ...(t?.meta?.innerInstructions || []).flatMap((x) => x.instructions || [])];
      const tr = ins.find((i) => i.program === 'system' && i.parsed?.type === 'transfer' && i.parsed?.info?.destination === h.owner);
      if (tr) funder = tr.parsed.info.source;
    }
    // 30/11 (NVIDIA CAT): a curva da pump.fun não vem na lista de pools do RugCheck e aparecia como "dono" de 98,5%.
    // Carteira com 20%+ da moeda e 1.000+ transações é pool ou curva, não gente: fica de fora
    if (ativa && (Number(h.pct) || 0) >= 20) return;
    donos.push({ owner: h.owner, conta: h.address, pct: Number(h.pct) || 0, ui: Number(h.uiAmount) || 0, ativa, nTx: n, idadeH, funder });
    if (cache && sigs) cache[h.owner] = { at: Date.now(), ativa, nTx: n, idadeH, funder };
  };
  for (let i = 0; i < top.length; i += lote) await Promise.all(top.slice(i, i + lote).map(umDono));
  const porF = new Map();
  for (const d of donos) if (d.funder) porF.set(d.funder, [...(porF.get(d.funder) || []), d]);
  const comum = [];
  for (const [f, l] of porF) {
    if (l.length < 2) continue;
    let exch = RX_CORRETORA.get(f);
    if (exch == null) { const s = await call('getSignaturesForAddress', [f, { limit: 1000 }]).catch(() => null); exch = (s?.length || 0) >= 1000; RX_CORRETORA.set(f, exch); }
    if (!exch) comum.push({ funder: f, n: l.length, pct: l.reduce((a, d) => a + d.pct, 0) });
  }
  const insRaw = (rep.insiderNetworks || []).reduce((a, x) => a + Number(x?.tokenAmount || 0), 0);
  let liqUsd = 0, soltaUsd = 0;
  for (const mk of rep.markets || []) {
    const usd = Number(mk?.lp?.baseUSD || 0) + Number(mk?.lp?.quoteUSD || 0);
    liqUsd += usd; soltaUsd += usd * (1 - Math.min(100, Math.max(0, Number(mk?.lp?.lpLockedPct || 0))) / 100);
  }
  // 10/12 (FOREST, Kerah): para quem o DEV passou moedas. Transferência (sem SOL voltando para ele) para outras carteiras é o
  // jeito de espalhar a fatia do lançamento e vender tudo junto depois. Olha as últimas 40 transações do criador (até 25
  // abertas); o resultado fica 30 min no cache para a recheca a cada 10 min não repetir as consultas
  let devPassou = null;
  const creator = rep.creator || rep.token?.mintAuthority || null;
  if (creator) {
    const ck = `dev:${mint}`, c = cache?.[ck];
    if (c && Date.now() - c.at < 30 * 60000) devPassou = c.r;
    else {
      try {
        const cs = ((await call('getSignaturesForAddress', [creator, { limit: 40 }]).catch(() => [])) || []).filter((x) => !x.err).slice(0, 25);
        const rec = new Map();
        for (let k = 0; k < cs.length; k += lote) for (const t of await Promise.all(cs.slice(k, k + lote).map((x) => call('getTransaction', [x.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]).catch(() => null)))) {
          if (!t?.meta) continue;
          const bal = (b, own) => (b || []).filter((y) => y.mint === mint && y.owner === own).reduce((a2, y) => a2 + Number(y.uiTokenAmount?.uiAmount || 0), 0);
          const dDev = bal(t.meta.postTokenBalances, creator) - bal(t.meta.preTokenBalances, creator);
          const i0 = (t.transaction?.message?.accountKeys || []).findIndex((k) => (k.pubkey || k) === creator);
          const dSol = i0 >= 0 ? (t.meta.postBalances[i0] - t.meta.preBalances[i0]) / 1e9 : 0;
          if (!(dDev < 0) || dSol > 0.01) continue; // saiu moeda do dev sem SOL voltando = transferência, não venda
          const donos = new Set([...(t.meta.postTokenBalances || []), ...(t.meta.preTokenBalances || [])].filter((y) => y.mint === mint && y.owner && y.owner !== creator).map((y) => y.owner));
          for (const o of donos) { if (pools.has(o)) continue; const d = bal(t.meta.postTokenBalances, o) - bal(t.meta.preTokenBalances, o); if (d > 0) rec.set(o, (rec.get(o) || 0) + d); }
        }
        const tot = [...rec.values()].reduce((a2, v) => a2 + v, 0);
        devPassou = { creator, carteiras: rec.size, pct: supply > 0 ? (tot / supply) * 100 : 0 };
        if (cache) cache[ck] = { at: Date.now(), r: devPassou };
      } catch { devPassou = null; }
    }
  }
  const redes = (rep.insiderNetworks || []).map((x) => ({ n: Number(x?.size) || 0, pct: supplyRaw > 0 ? (Number(x?.tokenAmount || 0) / supplyRaw) * 100 : 0, tipo: x?.type || null }))
    .filter((x) => x.n > 0).sort((a, b) => b.pct - a.pct).slice(0, 5);
  return { at: Date.now(), calls, donos, comum, redes, devPassou, insidersPct: supplyRaw > 0 ? (insRaw / supplyRaw) * 100 : 0, liqUsd, soltaUsd, holders: Number(rep.totalHolders) || null };
}
// Checagem leve (a cada hora): quanto os mesmos donos já venderam desde o raio-x, em % do total da moeda
export async function raioXLeve(donos) {
  let vendido = 0;
  for (const d of donos || []) {
    if (!d.conta || !(d.ui > 0)) continue;
    await sleep(120);
    let agora = 0;
    try { const b = await rpc('getTokenAccountBalance', [d.conta]); agora = Number(b?.value?.uiAmount || 0); } catch (e) { if (e.rateLimited) throw e; agora = 0; }
    vendido += d.pct * Math.max(0, 1 - agora / d.ui);
  }
  return vendido;
}
