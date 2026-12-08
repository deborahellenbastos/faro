// 07/12 20:50 (pedido da Kerah): investigar carteiras "distribuidoras". A FHpc...7wCT não compra moeda: parece mandar
// SOL para outras carteiras, que é quem compra e vende. Só leitura: lê as últimas transações da carteira, junta para
// quem ela mandou e de quem recebeu SOL e, das que receberam, olha se negociam moedas (quantas compras, vendas e
// moedas diferentes). O resultado vai para DIR/distribuidoras.json e entra no sim-dados.json (servidor-log).
// Roda no máximo a cada 6 h, para as carteiras de config seguir.investigar
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseOps } from './api.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
export const ARQ_DISTRIB = path.join(DIR, 'distribuidoras.json');
const RPC = () => process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SYS = '11111111111111111111111111111111';

async function rpc(method, params, tentativas = 3) {
  for (let i = 0; ; i++) {
    const res = await fetch(RPC(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (res.status === 429 && i < tentativas) { await sleep(3000 * (i + 1)); continue; }
    if (res.status === 429) throw new Error('RPC pediu pausa (429)');
    const j = await res.json();
    if (j.error) throw new Error(j.error.message || 'erro no RPC');
    return j.result;
  }
}
const getTx = (sig) => rpc('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);

// transferências de SOL (programa do sistema), inclusive as internas
export function transferenciasSol(tx) {
  const out = [];
  const ver = (ix) => { if ((ix.programId === SYS || ix.program === 'system') && /transfer/i.test(ix.parsed?.type || '') && ix.parsed?.info) { const i = ix.parsed.info; out.push({ de: i.source, para: i.destination, sol: Number(i.lamports || 0) / 1e9 }); } };
  for (const ix of tx?.transaction?.message?.instructions || []) ver(ix);
  for (const g of tx?.meta?.innerInstructions || []) for (const ix of g.instructions || []) ver(ix);
  return out;
}

export async function investigar(dono, { maxTx = 200, maxDestinos = 15, txPorDestino = 15, log = console.log } = {}) {
  const todas = (await rpc('getSignaturesForAddress', [dono, { limit: maxTx }])) || [];
  const r3 = (x) => +x.toFixed(3);
  const sigs = todas.filter((s) => !s.err);
  const saidas = new Map(), entradas = new Map();
  let lidas = 0, negociacoesProprias = 0, primeira = null, ultima = null, assinou = 0, deltaSol = 0, comErro = 0;
  const assinantes = new Map(), programas = new Map(), moedasTocadas = new Map();
  const cont = (mp, k) => mp.set(k, (mp.get(k) || 0) + 1);
  const soma = (mapa, k, sol, at) => { const x = mapa.get(k) || { carteira: k, n: 0, sol: 0, primeira: at, ultima: at }; x.n++; x.sol += sol; x.primeira = Math.min(x.primeira, at); x.ultima = Math.max(x.ultima, at); mapa.set(k, x); };
  for (const s of sigs) {
    let tx; try { tx = await getTx(s.signature); } catch (e) { if (/429/.test(e.message)) break; continue; }
    if (!tx || tx.meta?.err) continue;
    lidas++; const at = (tx.blockTime || s.blockTime || 0) * 1000;
    primeira = Math.min(primeira ?? at, at); ultima = Math.max(ultima ?? at, at);
    // 07/12 21:30: quem assina, que programas usa, quanto SOL a carteira ganhou/perdeu e em que moedas mexeu
    const keys = (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? { pubkey: k } : k));
    const ass = keys.find((k) => k.signer)?.pubkey; if (ass) cont(assinantes, ass); if (ass === dono) assinou++;
    for (const ix of tx.transaction?.message?.instructions || []) cont(programas, ix.programId || ix.program || '?');
    const iDono = keys.findIndex((k) => k.pubkey === dono);
    if (iDono >= 0) deltaSol += ((tx.meta?.postBalances?.[iDono] || 0) - (tx.meta?.preBalances?.[iDono] || 0)) / 1e9;
    for (const b of [...(tx.meta?.preTokenBalances || []), ...(tx.meta?.postTokenBalances || [])]) if (b.owner === dono && b.mint) cont(moedasTocadas, b.mint);
    for (const t of transferenciasSol(tx)) {
      if (t.de === dono && t.para !== dono) soma(saidas, t.para, t.sol, at);
      else if (t.para === dono && t.de !== dono) soma(entradas, t.de, t.sol, at);
    }
    try { negociacoesProprias += parseOps(tx, dono, s.signature).length; } catch { /* sem negociação */ }
    await sleep(150);
  }
    const destinos = [...saidas.values()].sort((a, b) => b.n - a.n || b.sol - a.sol);
  // das que mais receberam: elas negociam moedas?
  for (const d of destinos.slice(0, maxDestinos)) {
    try {
      const ss = ((await rpc('getSignaturesForAddress', [d.carteira, { limit: txPorDestino }])) || []).filter((x) => !x.err);
      let compras = 0, vendas = 0; const moedas = new Set(); let ultimaAt = null;
      for (const x of ss) {
        let tx; try { tx = await getTx(x.signature); } catch (e) { if (/429/.test(e.message)) break; continue; }
        if (!tx || tx.meta?.err) continue;
        ultimaAt = Math.max(ultimaAt ?? 0, (tx.blockTime || 0) * 1000);
        for (const o of parseOps(tx, d.carteira, x.signature) || []) { if (o.tokens > 0) compras++; else vendas++; if (o.mint) moedas.add(o.mint); }
        await sleep(150);
      }
      d.atividade = { txLidas: ss.length, compras, vendas, moedas: moedas.size, ultimaAt };
    } catch (e) { d.atividade = { erro: e.message }; }
  }
  const rel = {
    dono, at: Date.now(), txLidas: lidas, txComErro: todas.length - sigs.length, periodo: { de: primeira, ate: ultima }, negociacoesProprias, assinouEla: assinou, deltaSol: r3(deltaSol),
    assinantes: [...assinantes].sort((a, b) => b[1] - a[1]).slice(0, 10), programas: [...programas].sort((a, b) => b[1] - a[1]).slice(0, 10), moedasTocadas: [...moedasTocadas].sort((a, b) => b[1] - a[1]).slice(0, 10),
    mandouPara: destinos.length, recebeuDe: entradas.size,
    destinos: destinos.slice(0, 40).map((d) => ({ ...d, sol: r3(d.sol) })),
    origens: [...entradas.values()].sort((a, b) => b.sol - a.sol).slice(0, 15).map((d) => ({ ...d, sol: r3(d.sol) })),
  };
  log(`Distribuidora ${dono.slice(0, 4)}...${dono.slice(-4)}: ${lidas} transações lidas, mandou SOL para ${rel.mandouPara} carteiras, recebeu de ${rel.recebeuDe}, ${negociacoesProprias} negociações próprias`);
  return rel;
}

export async function rodarInvestigacoes(cfg, { estadoDir, log = console.log } = {}) {
  const lista = (cfg?.seguir?.investigar || []).filter((x) => typeof x === 'string' && x.length >= 32);
  if (!lista.length || process.env.GITHUB_ACTIONS) return;
  const marca = path.join(estadoDir, 'distribuidoras-v2.at'); // v2: roda de novo uma vez com os campos novos
  try { if (Date.now() - Number(await readFile(marca, 'utf8')) < 6 * 3600000) return; } catch { /* primeira vez */ }
  await writeFile(marca, String(Date.now())); // marca antes: se der erro, não tenta de novo a cada rodada
  let atual = {}; try { atual = JSON.parse(await readFile(ARQ_DISTRIB, 'utf8')); } catch { /* primeira vez */ }
  for (const dono of lista) { try { atual[dono] = await investigar(dono, { log }); } catch (e) { log(`Distribuidora ${dono.slice(0, 4)}: falhou (${e.message})`); } }
  await mkdir(DIR, { recursive: true }); await writeFile(ARQ_DISTRIB, JSON.stringify(atual));
}
