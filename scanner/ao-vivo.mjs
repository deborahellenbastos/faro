// 03/12 (pedido da Kerah): "assim que as carteiras que eu sigo comprarem, aparecer pra mim no primeiro minuto".
// A rodada do robô lê as carteiras seguidas a cada ~2 min (e o painel ainda espera o GitHub), então a compra chegava
// 2 a 4 min depois. Este laço roda sozinho, em paralelo, e olha as carteiras seguidas a cada 15 s.
// Grava só uma lista curta (últimos 30 min) em ao-vivo.json, que o painel lê pelo servidor (GET /radar/ao-vivo).
// Não avisa no celular e não mexe no estado do robô: a rodada continua registrando tudo como antes.
// 06/12: compra só pela compra automática das carteiras seguidas (scanner/seguir-auto.mjs, seguir.compraAuto no config)
// Usa o RPC público (publicnode) para não gastar as consultas do RPC do robô; se ele falhar, usa o do robô.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { gtPrioridade, parseOps, getRugReport, assinaturasNovas } from './api.mjs';
import { summarizeRug } from './analyze.mjs';
gtPrioridade('alta'); // 06/12: compra e venda passam na frente da rodada na fila do GeckoTerminal
import { lerSeguidas, lentasDaVolta } from './manual.mjs';
import { autoComprar } from './seguir-auto.mjs';
import { createTrader } from './trader.mjs';
import { avisar } from './push.mjs';
import { rodadaForca } from './forca.mjs';
import { rodadaProva } from './prova.mjs';
import { vigiarAchar } from './achar.mjs';
import { lerFontes, daFonte, conferirIdade, lerGuardadas, guardar, gravarGuardadas } from './fontes.mjs';
import { contar, conferir, publicar, anotar, nomear } from './hoje.mjs';
import { ESCONDE_ENV, alertaEnvolvido, jaBarradaPorEnvolvido, checarMoeda, motivoBloqueio, creatorLembrado, lerBloqueio, mintsDosDonos, devLancDe, nasceuMortaHist, banirMorta, primeiraVermelha, devHistoricoRuim, pedirCreators, resumoCreators } from './bloqueio.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ARQ = path.join(DIR, 'ao-vivo.json');
const INTERVALO = Number(process.env.FARO_AOVIVO_SEG || 15) * 1000;
const GUARDA = 30 * 60000;          // compras dos últimos 30 min
const MAX_TX = 6;                    // por carteira e por volta: as mais novas (robô de giro faz muitas)
const RPCS = ['https://solana-rpc.publicnode.com', process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'];
const IGNORAR = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [ao vivo] ${s}`);

let rpcIdx = 0;
const falhasTx = new Map(); // assinatura -> quantas voltas seguidas a leitura falhou
const USO = { dia: null, robo: 0, publico: 0 }; // 13/12: chamadas do dia por destino
async function rpc(method, params) {
  let erro, semMarcador = false;
  const base = rpcIdx; // 22/12: ordem fixa. Antes a 2ª tentativa caía no mesmo endereço que tinha acabado de falhar e o reserva nunca era usado
  for (let k = 0; k < RPCS.length; k++) {
    const url = RPCS[(base + k) % RPCS.length];
    { const d = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10); if (USO.dia !== d) { USO.dia = d; USO.robo = 0; USO.publico = 0; } if (/publicnode|mainnet-beta/.test(url)) USO.publico++; else USO.robo++; }
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) });
      if (r.status === 429) throw new Error('429');
      const j = await r.json(); if (j.error) throw new Error(j.error.message || 'erro no RPC');
      return j.result;
    } catch (e) { erro = e; if (/not found/i.test(e.message || '')) semMarcador = true; else rpcIdx = (base + k + 1) % RPCS.length; }
  }
  if (semMarcador) erro.semMarcador = true;
  throw erro;
}
// 06/12 12:40: a Solana já tem transações na versão 1. Pedindo só a versão 0, o RPC recusava ("Transaction version (1)
// is not supported") e as compras dessas transações (H9ku, FHpc, sigh, Carteira 2) sumiam. Pede a maior que aparecer
let txVersion = 1;
async function getTx(sig) {
  try { return await rpc('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: txVersion, commitment: 'confirmed' }]); }
  catch (e) { const m = /version \((\d+)\)/i.exec(e.message || ''); if (m && Number(m[1]) > txVersion) { txVersion = Number(m[1]); return getTx(sig); } throw e; }
}

async function ler() { try { return JSON.parse(await readFile(ARQ, 'utf8')); } catch { return { lastSig: {}, compras: [] }; } }
async function gravar(j) { await mkdir(DIR, { recursive: true }); const tmp = ARQ + '.tmp'; await writeFile(tmp, JSON.stringify(j)); await rename(tmp, ARQ); }

// Nome, foto e valor de mercado das moedas novas (DexScreener, uma consulta para até 30 moedas)
const lancVisto = new Map(); // 19/12: mint -> true (morta) ou hora da última conferência ok (primeira hora e queda do topo nas velas)
const pvVisto = new Map(); // 19/12: mint -> primeira vela vermelha?
const devHistVisto = new Map(); // 19/12 01:39: mint -> motivo do dev com histórico (null = limpo)
let devHistPausa = 0;
let todasSeguidas = [];
async function infos(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 30) {
    try {
      const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`, { signal: AbortSignal.timeout(10000) });
      for (const p of (await r.json()) || []) {
        const m = p.baseToken?.address; if (!m) continue;
        if (out[m] && (out[m].liq || 0) >= (p.liquidity?.usd || 0)) continue;
        out[m] = { symbol: p.baseToken.symbol, name: p.baseToken.name, img: p.info?.imageUrl || null, mcap: p.marketCap || p.fdv || null, priceUsd: Number(p.priceUsd) || null, liq: p.liquidity?.usd || 0, criada: p.pairCreatedAt || null, buys5: Number(p.txns?.m5?.buys) || 0, sells5: Number(p.txns?.m5?.sells) || 0, pair: p.pairAddress || null, quote: String(p.quoteToken?.symbol || '').toUpperCase() || null };
      }
    } catch { /* sem nome: o painel mostra o endereço */ }
  }
  return out;
}

// 13/12 (Kerah: até 60 carteiras seguidas; 100 desde 31/12): duas velocidades. As carteiras que a compra automática copia de verdade
// (perfil validado, ou a lista da compra automática) são olhadas a cada volta (15 s); as outras, que servem só para a
// simulação e a análise, a cada 60 s. Assim mais carteiras não atrasam a cópia nem gastam 4x mais RPC
const LENTA_MS = Number(process.env.FARO_AOVIVO_LENTA_SEG || 60) * 1000;
const ultimaLenta = new Map();
async function rapidas(todas) {
  try {
    const c = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8')).seguir?.compraAuto || {};
    // 22/12: carteiras = 'estrelas' (modo Cópia) é um texto, não uma lista: virava letras soltas, nenhuma ⭐ era rápida e
    // a cópia só as via a cada 60 s
    let copia = c.perfilValidado?.ligado ? c.perfilValidado.carteiras || [] : [];
    if (copia === 'estrelas' || copia === 'diamantes') copia = todas.filter((w) => /^(⭐|💎)/u.test(String(w.apelido || '').trim()));
    const l = [...(Array.isArray(copia) ? copia : []), ...(Array.isArray(c.carteiras) ? c.carteiras : [])];
    return new Set(l.map((x) => (typeof x === 'string' ? x : x?.endereco)).filter(Boolean));
  } catch { return new Set(); }
}
async function volta(cfg) {
  const tV = Date.now();
  const todas = (await lerSeguidas(cfg.seguir?.carteiras || []).catch(() => cfg.seguir?.carteiras || [])).filter((w) => w?.endereco && w.ligado !== false);
  todasSeguidas = todas;
  const RAP = await rapidas(todas);
  const vez = new Set(lentasDaVolta(todas.filter((w) => !RAP.has(w.endereco)), ultimaLenta, tV, LENTA_MS)), lista = todas.filter((w) => RAP.has(w.endereco) || vez.has(w));
  for (const w of lista) if (!RAP.has(w.endereco)) ultimaLenta.set(w.endereco, tV);
  const j = await ler(); j.lastSig = j.lastSig || {}; j.lastAt = j.lastAt || {}; j.compras = j.compras || [];
  const now = Date.now(), novas = [], vendas = [];
  const marcar = (dono, s) => { j.lastSig[dono] = s?.signature || null; if (s?.blockTime) j.lastAt[dono] = s.blockTime * 1000; };
  const fontes = await readFile(path.join(root, 'config.json'), 'utf8').then((t) => lerFontes(JSON.parse(t), todas)).catch(() => []), daF = []; // 31/12: carteiras que só mostram moeda nova para o perfil Kerah (nnnL)
  for (const w of [...lista, ...fontes]) {
    const dono = w.endereco, apelido = w.apelido || `${dono.slice(0, 4)}...${dono.slice(-4)}`;
    try {
      const { sigs, topo, refeito } = await assinaturasNovas(rpc, dono, j.lastSig[dono], { limit: 40, desde: Math.max(now - GUARDA, j.lastAt[dono] || 0) });
      if (refeito) log(`${apelido}: o servidor não tem mais a última transação lida; recomecei pelas mais novas (${sigs.length} recentes)`);
      if (refeito && !sigs.length) { if (topo) marcar(dono, topo); continue; }
      if (!j.lastSig[dono]) { marcar(dono, topo); continue; } // primeira vez: só marca o ponto de partida
      if (!sigs.length) continue;
      // 06/12 (H9ku): o marcador só avança até a última transação lida com sucesso. Antes ele ia para a mais nova logo de
      // cara e, se a leitura da transação falhava (RPC 429), a compra se perdia para sempre (a H9ku comprou XMk6ab e
      // M4uRHk e o laço ao vivo não viu)
      const boas = sigs.filter((s) => !s.err), lista = boas.slice(0, MAX_TX).reverse();
      if (!lista.length) marcar(dono, sigs[0]); // só transações com erro: pula todas
      else if (boas.length > MAX_TX) marcar(dono, boas[MAX_TX]); // as mais antigas que as MAX_TX novas ficam de fora (como antes)
      for (const x of lista) {
        if (x.blockTime && now - x.blockTime * 1000 > GUARDA) { marcar(dono, x); continue; }
        let erroTx = null;
        const tx = await getTx(x.signature).catch((e) => { erroTx = e; return undefined; });
        // 22/12: resposta vazia (servidor ainda sem a transação) conta como falha e tenta de novo; antes a compra se perdia
        if (tx == null) {
          // 06/12 12:31: tenta a mesma transação até 3 voltas; depois pula (antes ficava preso nela e não via mais nada)
          const k = x.signature, n = (falhasTx.get(k) || 0) + 1; falhasTx.set(k, n);
          if (n < 3) { log(`${apelido}: não consegui ler uma transação (${String(erroTx?.message || 'ainda não disponível').slice(0, 80)}); tento de novo na próxima volta`); break; }
          log(`${apelido}: pulei uma transação que não deu para ler 3 vezes (${String(erroTx?.message || 'não disponível').slice(0, 80)})`);
          falhasTx.delete(k); marcar(dono, x); continue;
        }
        falhasTx.delete(x.signature); marcar(dono, x);
        if (tx.meta?.err) continue;
        for (const o of parseOps(tx, dono, x.signature)) {
          // 06/12: vendas também (a compra automática espera a nnnL vender antes de entrar)
          if (o.tokens < 0 && o.sol > 0 && !IGNORAR.has(o.mint)) { if (!w.fonte) vendas.push({ mint: o.mint, carteira: dono, apelido, sol: +o.sol.toFixed(4), tokens: -o.tokens, at: (x.blockTime || now / 1000) * 1000, sig: x.signature }); continue; }
          if (!(o.tokens > 0 && o.sol < 0) || IGNORAR.has(o.mint)) continue;
          if (w.fonte) { const f = daFonte(w, o, (x.blockTime || now / 1000) * 1000, [...daF, ...(j.brutas || [])]); if (f) daF.push(f); continue; }
          if (j.compras.some((c) => c.sig === x.signature && c.mint === o.mint)) continue;
          novas.push({ mint: o.mint, carteira: dono, apelido, sol: +(-o.sol).toFixed(4), tokens: o.tokens, at: (x.blockTime || now / 1000) * 1000, sig: x.signature, visto: now });
        }
        await sleep(120);
      }
    } catch (e) { log(`${apelido}: ${e.message}`); }
  }
  try { j.hoje = await conferir(contar(j.hoje, novas, now), todas.map((w) => w.endereco), now, { log }); } catch (e) { log(`compras de hoje: ${e.message}`); } // 29/12: antes de qualquer filtro
  if (novas.length) {
    const inf = await infos([...new Set(novas.map((c) => c.mint))]);
    for (const c of novas) { Object.assign(c, inf[c.mint] || {}); delete c.liq; log(`${c.apelido} comprou ${c.symbol || c.mint.slice(0, 6)} (${c.sol} SOL), ${Math.round((Date.now() - c.at) / 1000)} s depois`); }
    for (const c of novas) { delete c.buys5; delete c.sells5; delete c.pair; }
    // 19/12 00:45 (Kerah, pumpmas): par só contra outra moeda (PUMP etc.) não dá para comprar com SOL: não aparece
    for (let i = novas.length - 1; i >= 0; i--) { const q = novas[i].quote; delete novas[i].quote; if (q && !['SOL', 'WSOL', 'USDC', 'USDT'].includes(q)) { log(`${novas[i].symbol || novas[i].mint.slice(0, 6)}: par só contra ${q}, fora das Compraram agora`); anotar(j.hoje, novas[i].mint, { sym: novas[i].symbol, motivo: 'par' }); novas.splice(i, 1); } }
  }
  // 29/12: a cópia SIMULADA das carteiras em teste recebe todas as compras delas, até as que a lista negra barra (15 mil devs em 29/12).
  // Sem isso a FycY ficou 5 dias em teste com 0 cópias. Só simulação: lista, avisos e compra automática seguem com o filtro
  const brutas = novas.map((c) => ({ ...c }));
  j.brutas = [...brutas.map((c) => ({ mint: c.mint, carteira: c.carteira, symbol: c.symbol || null, sol: c.sol, tokens: c.tokens, at: c.at })), ...daF, ...(j.brutas || [])].filter((c) => now - c.at < 2 * 3600000).slice(0, 400); // 30/12: para o perfil Meu jeito (scanner/jeito.mjs)
  try { const F = await conferirIdade(j.brutas, now); if (F.length) { gravarGuardadas(guardar(lerGuardadas(), F, now)); for (const c of F) log(`fonte ${c.fonte}: ${c.mint.slice(0, 6)} comprada com ${c.idadeSeg < 120 ? `${c.idadeSeg} s` : `${Math.round(c.idadeSeg / 60)} min`} de vida${c.nova ? ', vai para o perfil Kerah' : ', velha: não traz'}`); } } catch (e) { log(`fontes: ${e.message}`); }
  // 19/12 (pedido da Kerah): LISTA NEGRA DE DEVS (scanner/bloqueio.mjs). Antes de aparecer na lista, de ir para a compra
  // automática e para a força: dev bloqueado ou carteira bloqueada entre os donos = descartada. Sem creator conhecido
  // ainda = fica esperando (j.esperaCreator) e é conferida de novo a cada volta, até 30 min
  {
    const esp = (j.esperaCreator || []).filter((c) => now - (c.at || 0) <= GUARDA);
    const todas = [...esp, ...novas], ordem = [...novas, ...esp].map((c) => c.mint), aguardam = [], vistos = new Map();
    novas.length = 0;
    let hist = 0;
    // 22/12: a leitura do dev saiu do laço (era uma moeda por vez e a volta de 15 s levava 2 min). As compras novas primeiro
    const venceram = (j.esperaCreator || []).length - esp.length;
    if (venceram) log(`${venceram} compras desistidas: 30 min sem conseguir ler o dev da moeda`);
    await pedirCreators(ordem);
    for (const c of todas) {
      let r = vistos.get(c.mint);
      if (!r) {
        r = await checarMoeda({ mint: c.mint, symbol: c.symbol || null, funil: 'Compras ao vivo das seguidas', log, resolver: false }).catch(() => ({ estado: 'desconhecido' }));
        // 19/12 03:29 (Kerah, SEYONG de 367 h nas Compraram agora): moeda velha tem a primeira hora conferida nas velas.
        // Despencou no lançamento = some e bane. Até 3 consultas novas por volta; a que não coube espera a próxima volta
        if (r.estado === 'ok' && c.criada && now - c.criada >= 65 * 60000) {
          if (lancVisto.has(c.mint)) { if (lancVisto.get(c.mint) === true) r = { estado: 'bloqueada', morta: true }; }
          else if (hist >= 3) r = { estado: 'desconhecido' };
          else {
            hist++;
            const h = await nasceuMortaHist(c.mint, { criada: c.criada }).catch(() => null);
            if (h) lancVisto.set(c.mint, h.morta ? true : now); // 19/12: sem velas nenhuma também conta como vista (não gasta vaga de novo)
            if (h?.morta) {
              r = { estado: 'bloqueada', morta: true };
              log(`MORREU (histórico nas velas): ${c.symbol || c.mint.slice(0, 6)} caiu ${h.quedaPct}% do topo (${h.regra || "despencou"}): fora das Compraram agora${h.banir === false ? '' : ' (ban)'}`);
              const seg = new Set([...todasSeguidas.map((w) => w.endereco), (process.env.FARO_WALLET || '').trim()].filter(Boolean));
              if (h.banir !== false) await banirMorta({ mint: c.mint, symbol: c.symbol || null, creator: creatorLembrado(c.mint), nascida: c.criada, fora: seg, funil: 'Compras ao vivo das seguidas (lançamento)', log }).catch((e) => log(`ban: ${e.message}`));
            }
          }
        }
        vistos.set(c.mint, r);
      }
      if (r.estado === 'bloqueada') anotar(j.hoje, c.mint, { motivo: r.morta ? 'morta' : 'dev' });
      if (r.estado === 'ok') novas.push(c); else if (r.estado === 'desconhecido') aguardam.push(c);
    }
    j.esperaCreator = aguardam;
    { const r = resumoCreators(); if (aguardam.length || r) log(`${aguardam.length} compras esperando o creator da moeda (lista negra de devs)${r ? `. Leitura do dev: ${r}` : ''}`); }
    // lista editada ou carteira bloqueada que entrou depois: tira também o que já estava na lista
    const L = await lerBloqueio().catch(() => null), dm = await mintsDosDonos().catch(() => null);
    for (const c of j.compras || []) { // as que já estavam na lista também (SEYONG estava lá)
      if (hist >= 3 || !c.criada || now - c.criada < 65 * 60000 || lancVisto.get(c.mint) === true || (lancVisto.has(c.mint) && now - lancVisto.get(c.mint) < 30 * 60000)) continue; // 19/12 01:49: reconfere a cada 30 min (queda do topo)
      hist++;
      const h = await nasceuMortaHist(c.mint, { criada: c.criada }).catch(() => null);
      if (h) lancVisto.set(c.mint, h.morta ? true : now); // 19/12: sem velas nenhuma também conta como vista (não gasta vaga de novo)
      if (h?.morta) {
        log(`MORREU (histórico nas velas): ${c.symbol || c.mint.slice(0, 6)} caiu ${h.quedaPct}% do topo (${h.regra || "despencou"}): fora das Compraram agora${h.banir === false ? '' : ' (ban)'}`);
        const seg = new Set([...todasSeguidas.map((w) => w.endereco), (process.env.FARO_WALLET || '').trim()].filter(Boolean));
        if (h.banir !== false) await banirMorta({ mint: c.mint, symbol: c.symbol || null, creator: creatorLembrado(c.mint), nascida: c.criada, fora: seg, funil: 'Compras ao vivo das seguidas (lançamento)', log }).catch((e) => log(`ban: ${e.message}`));
      }
    }
    // 19/12 01:09 (Kerah): primeira vela vermelha = fora das Compraram agora (sem ban). Até 4 consultas novas por volta
    { let pv = 0; for (const c of j.compras || []) { if (pvVisto.has(c.mint) || pv >= 4 || !c.criada) continue; pv++; const r = await primeiraVermelha(c.mint, { criada: c.criada }).catch(() => null); if (r != null) pvVisto.set(c.mint, r); if (r) log(`${c.symbol || c.mint.slice(0, 6)}: primeira vela vermelha, fora das Compraram agora`); } }
    j.compras = (j.compras || []).filter((c) => lancVisto.get(c.mint) !== true && !pvVisto.get(c.mint));
    if (L) { const fica = []; for (const c of j.compras) if (!(ESCONDE_ENV && (await alertaEnvolvido(c.mint) || await jaBarradaPorEnvolvido(c.mint))) && !motivoBloqueio({ mint: c.mint, creator: creatorLembrado(c.mint), donosMints: dm, devLanc: await devLancDe(c.mint).catch(() => null) }, L)) fica.push(c); j.compras = fica; }
  }
  // 06/12: compra automática das carteiras (seguir.compraAuto). Roda toda volta: as moedas que esperam a venda da
  // nnnL são conferidas de novo a cada 15 s. O config é relido a cada volta
  try {
    const fresh = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
    // 06/12 13:58: roda também com a compra desligada, para o "sair junto" da H9ku valer nas posições que ficaram abertas
    const saldoDe = async (dono, mint) => { const r = await rpc('getTokenAccountsByOwner', [dono, { mint }, { encoding: 'jsonParsed' }]); return (r?.value || []).reduce((a, c) => a + Number(c.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0), 0); };
    if (fresh.seguir?.compraAuto) await autoComprar({ novas, vendas, cfg: { ...cfg, seguir: fresh.seguir }, trader: fresh.seguir.compraAuto.ligado ? await traderDe() : null, log, avisar, saldoDe });
  } catch (e) { log(`compra auto (carteiras): erro ${e.message}`); }
  // 13/12 (pedido da Kerah): sinal de força depois dos 15 min de vida, só observação (scanner/forca.mjs)
  try { const fresh = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8')); await rodadaForca({ novas, cfg: fresh, log, avisar, rpc }); { const ok = new Set(novas.map((c) => c.sig)); await rodadaProva({ novas: brutas.map((c) => ({ ...c, barrada: !ok.has(c.sig) })), vendas, cfg: fresh, log, avisar }); } }
  catch (e) { log(`força: erro ${e.message}`); }
  j.compras = [...novas, ...j.compras].filter((c) => now - (c.at || 0) <= GUARDA).sort((a, b) => b.at - a.at).slice(0, 80);
  // 19/12 01:39 (Kerah: "nas Carteiras não quero nem sentir o cheiro de moeda de dev golpista, com histórico dessas moedas
  // mortas"): dev conferido no RugCheck (rugada, "Creator history of rugged tokens", dev em série, moedas anteriores mortas)
  // = fora das Compraram agora e dev no ban. Até devHistPorVolta consultas novas por volta (as mais novas primeiro)
  if (Date.now() >= devHistPausa) {
    let n = 0; const porVolta = cfg.seguir?.devHistPorVolta ?? 3;
    for (const c of j.compras) {
      if (devHistVisto.has(c.mint) || n >= porVolta) continue;
      n++;
      let sum = null;
      try { sum = summarizeRug(await getRugReport(c.mint)); } catch (e) { if (e.rateLimited || /429/.test(e.message)) { devHistPausa = Date.now() + 60000; break; } continue; }
      if (!sum || sum.vazio) continue; // RugCheck ainda sem a moeda: tenta na próxima volta
      const dh = devHistoricoRuim(sum, cfg.filtros || {}); devHistVisto.set(c.mint, dh || null);
      if (devHistVisto.size > 5000) devHistVisto.delete(devHistVisto.keys().next().value);
      if (!dh) continue;
      log(`DEV COM HISTÓRICO [Compraram agora]: ${c.symbol || c.mint.slice(0, 6)} - ${dh}: fora da lista, dev no ban`);
      const seg = new Set([...todasSeguidas.map((w) => w.endereco), (process.env.FARO_WALLET || '').trim()].filter(Boolean));
      await banirMorta({ mint: c.mint, symbol: c.symbol || null, creator: creatorLembrado(c.mint) || sum.creator || null, nascida: c.criada || null, fora: seg, funil: 'Compras ao vivo das seguidas (dev com histórico)', log, soDev: true }).catch((e) => log(`ban: ${e.message}`));
    }
    j.compras = j.compras.filter((c) => !devHistVisto.get(c.mint));
  }
  // 29/12: nome e motivo das moedas que saíram da lista, para o painel mostrar "o que ficou de fora"
  try { if (j.hoje) { for (const c of brutas) anotar(j.hoje, c.mint, { sym: c.symbol }); for (const m of Object.keys(j.hoje.m)) { if (lancVisto.get(m) === true) anotar(j.hoje, m, { motivo: 'morta' }); if (devHistVisto.get(m)) anotar(j.hoje, m, { motivo: 'dev' }); } await nomear(j.hoje, infos, now); publicar(j.hoje, now); } } catch (e) { log(`compras de hoje: ${e.message}`); }
  j.at = now;
  // 13/12: saúde do laço para o painel (tempo da volta, quantas carteiras em cada velocidade, chamadas de RPC do dia)
  let rod = null; try { rod = JSON.parse(await readFile(path.join(DIR, 'rpc-rodada.json'), 'utf8')); } catch { /* ainda sem */ }
  const nRap = todas.filter((w) => RAP.has(w.endereco)).length;
  j.saude = { voltaMs: Date.now() - tV, olhadas: lista.length, rapidas: nRap, lentas: todas.length - nRap, total: todas.length, rpcDia: USO.dia, rpcAoVivo: USO.robo + USO.publico, rpcAoVivoRobo: USO.robo, rpcRodadaRobo: rod?.dia === USO.dia ? rod.robo : null, rpcRodadaPublico: rod?.dia === USO.dia ? rod.publico : null };
  await gravar(j);
}

const cfg = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
// Trader só é criado quando a compra automática das carteiras está ligada (carrega a chave do robô)
let trader;
async function traderDe() {
  if (trader !== undefined) return trader;
  const fresh = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
  if (!fresh.seguir?.compraAuto?.ligado) return null;
  // A carteira do robô vem do ambiente (FARO_WALLET), como na rodada: o trader só compra se a chave for dela
  const w = (process.env.FARO_WALLET || '').trim(); if (w) cfg.carteira = { ...(cfg.carteira || {}), enderecoPublico: w };
  trader = await createTrader(cfg, (s) => log(s)).catch((e) => { log(`trader: ${e.message}`); return null; });
  return trader;
}
const ATE = Date.now() + Number(process.argv[2] || 0) * 1000; // rodar.sh reinicia de tempos em tempos (pega código novo)
while (!process.argv[2] || Date.now() < ATE) {
  const t0 = Date.now();
  try { await volta(cfg); } catch (e) { log(`erro: ${e.message}`); }
  try { await vigiarAchar({ log }); } catch (e) { log(`achar carteiras: ${e.message}`); } // 23/12: link colado no painel
  await sleep(Math.max(2000, INTERVALO - (Date.now() - t0)));
}
