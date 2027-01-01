// Módulo de compra automática via Jupiter. VEM DESLIGADO.
// Compra no sinal de "Boa entrada" e só com as TRÊS travas ligadas:
//   1. config.json -> "compra": { "ativada": true }
//   2. No GitHub: variável AUTO_BUY = true (Settings > Secrets and variables > Actions > Variables)
//   3. O interruptor do painel (memo "faro:compra=on" assinado pela sua carteira na Phantom)
// E dos segredos: SOLANA_PRIVATE_KEY (carteira SÓ do robô), JUPITER_API_KEY, SOLANA_RPC_URL (opcional).
//
// Venda automática (golpe no contrato): também VEM DESLIGADA. Precisa de
//   1. config.json -> "venda": { "automatica": true }
//   2. No GitHub: variável AUTO_SELL = true
// E do segredo SOLANA_PRIVATE_KEY da MESMA carteira do FARO_WALLET (o robô confere antes de vender).

import { fetchRpc } from './api.mjs';
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const JUP = 'https://api.jup.ag/swap/v1';

// Confere a transação pronta de terceiros antes de assinar. Devolve o motivo da recusa, ou null
export function reservaRuim(tx, me, progs) {
  const m = tx?.message, K = m?.staticAccountKeys?.map((k) => k.toBase58()) || []; if (!K.length || K[0] !== me) return 'quem paga não é a carteira'; if (m.header.numRequiredSignatures !== 1) return 'pede outra assinatura'; let sai = 0, pump = false;
  for (const i of m.compiledInstructions) {
    const p = K[i.programIdIndex], d = Buffer.from(i.data); if (!p || !progs.has(p)) return `programa desconhecido ${p || ''}`; if (/^(6EF8|pAMM)/.test(p)) pump = true;
    if (p === '11111111111111111111111111111111') { if (d.readUInt32LE(0) !== 2) return 'instrução de sistema diferente de transferência'; if (K[i.accountKeyIndexes[0]] === me) sai += Number(d.readBigUInt64LE(4)); }
    if (/^Token(keg|zQd)/.test(p)) { if (![1, 9, 16, 17, 18].includes(d[0])) return 'mexe direto nas moedas da carteira'; if (d[0] === 9 && K[i.accountKeyIndexes[1]] !== me) return 'fecha conta para outra carteira'; }
  }
  if (!pump) return 'não vende na pump.fun'; return sai > 5_000_000 ? `manda ${sai / 1e9} SOL para fora` : null;
}
// 31/12 00:25 (Kerah, durag: "essa venda foi tardia"): venda de proteção que insiste na hora. A 1ª ordem foi recusada porque o preço caiu mais que o limite antes de
// ela entrar; o robô só soube 11 s depois e esperou mais 5 s para tentar de novo. Agora:
//  - recusada: monta outra com o preço novo no mesmo instante (até max ordens)
//  - no caminho há 3 s e o preço já passou do limite dela: manda outra sem esperar a recusa. Só em venda de TUDO (umaSo = false): cada ordem pede o saldo
//    inteiro, então depois que uma entra as outras não têm o que vender
// enviar() -> { sig, min (mínimo aceito), quote, raw, altura }. status([sig]) -> [{ err, confirmationStatus } | null]. cotar() -> quanto pagaria agora
export async function insistir({ enviar, status, cotar, reenviar = () => {}, venceu = async () => false, umaSo = false, max = 4, limite = 90000, passo = 700, log = () => {}, agora = Date.now, espera = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const T = agora(), O = [], nova = async () => { const x = await enviar(); O.push(Object.assign(x, { at: agora(), re: agora() })); }; let cot = 0, alt = agora(), erro = null; await nova();
  while (agora() - T < limite) {
    const vivas = O.filter((x) => !x.err); let L = null; try { L = await status(vivas.map((x) => x.sig)); } catch { /* sem resposta: pergunta de novo */ }
    if (L) { const i = L.findIndex((s) => s && !s.err && /^(confirmed|finalized)$/.test(s.confirmationStatus || '')); if (i >= 0) return { ...vivas[i], ordens: O.length };
      L.forEach((s, k) => { if (s?.err) { vivas[k].err = s.err; erro = s.err; } else vivas[k].entrou = !!s; }); }
    if (agora() - alt > 5000) { alt = agora(); for (const x of vivas) if (!x.err && !x.entrou && await venceu(x).catch(() => false)) { x.err = 'expirou'; erro = 'expirou'; } }
    const v = O.filter((x) => !x.err), u = O[O.length - 1];
    if (!v.length) { if (O.length >= max) throw new Error(`Venda falhou na blockchain: ${JSON.stringify(erro)}`); log(`ordem recusada (${JSON.stringify(erro).slice(0, 80)}) ${((agora() - u.at) / 1000).toFixed(1)} s depois; mandando outra com o preço de agora`); await nova(); continue; }
    if (!umaSo && O.length < max && !v.some((x) => x.entrou) && agora() - u.at > 3000 && agora() - cot > 2000) { cot = agora(); const q = await cotar().catch(() => null); if (q > 0 && q < u.min * 1.03) { log('o preço passou do limite da ordem que está no caminho; mandando outra com o preço de agora'); await nova().catch(() => {}); } }
    for (const x of v) if (agora() - x.re > 1500) { x.re = agora(); reenviar(x); }
    await espera(passo);
  }
  throw new Error(`sem confirmação em ${limite / 1000} s (${O[O.length - 1].sig}); confira na carteira`);
}
// 01/01 10:26 (Kerah, COMPUTER): a moeda migrou e em 2 s foi de 2,26e-5 (preço da decisão) para 2,84e-5 na cotação, 41% acima da 1ª verde. A regra dela é no
// máximo 25%. Agora o preço da COTAÇÃO, o que vai ser pago mesmo, também respeita o limite. teto = { sol: SOL por moeda, dec: casas decimais }
export function acimaDoTeto(outAmount, lamports, teto) {
  if (!(teto?.sol > 0) || !(Number(outAmount) > 0)) return null; const px = lamports / 1e9 / (Number(outAmount) / 10 ** (teto.dec ?? 6));
  return px > teto.sol * 1.02 ? `o preço disparou na hora da compra: ${Math.round((px / teto.sol - 1) * 100)}% acima do limite` : null;
}
export async function createTrader(cfg, log) {
  const buyOn = cfg?.compra?.ativada === true && process.env.AUTO_BUY === 'true';
  const sellOn = cfg?.venda?.automatica === true && process.env.AUTO_SELL === 'true';
  // Venda no lucro (posições pequenas): liga/desliga pela variável LUCRO_AUTO do GitHub
  const profitOn = cfg?.venda?.lucro?.ligado === true && process.env.LUCRO_AUTO !== 'false';
  // Vigia rápida (queda forte de preço ou liquidez): liga/desliga pela variável VIGIA do GitHub
  const watchOn = cfg?.venda?.vigia?.ligado === true && process.env.VIGIA !== 'false';
  if (!buyOn && !sellOn && !profitOn && !watchOn) return null;
  const key = process.env.SOLANA_PRIVATE_KEY;
  const jupKey = process.env.JUPITER_API_KEY;
  if (!key || !jupKey) {
    log('Compra/venda automática ligada, mas faltam os segredos SOLANA_PRIVATE_KEY ou JUPITER_API_KEY. Nada foi feito.', true);
    return null;
  }
  // Bibliotecas só são carregadas quando a compra está ligada
  const { Connection, Keypair, VersionedTransaction, LAMPORTS_PER_SOL } = await import('@solana/web3.js');
  const bs58 = (await import('bs58')).default;
  const wallet = Keypair.fromSecretKey(bs58.decode(key.trim()));
  const conn = new Connection(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', { commitment: 'confirmed', fetch: fetchRpc, disableRetryOnRateLimit: true }); // 30/12: com reserva (api.mjs)
  // 10/12: confirma a transação PERGUNTANDO o status ao RPC (HTTP), sem WebSocket. O confirmTransaction da
  // biblioteca escuta por WebSocket; a Alchemy (RPC do laboratório) recusa o WebSocket (erros 403/429) e a
  // compra/venda ficava pendurada até a rodada ser derrubada por tempo, mesmo com a transação já feita.
  // Devolve o mesmo formato do confirmTransaction ({ value: { err } }).
  async function confirmar(sig, lastValidBlockHeight, raw = null) { // raw: reenvia a MESMA transação assinada a cada ~2 s até confirmar (mesma assinatura: nunca compra ou vende duas vezes)
    const ate = Date.now() + 90000;
    while (Date.now() < ate) {
      try {
        const st = (await conn.getSignatureStatuses([sig])).value?.[0];
        if (st?.err) return { value: { err: st.err } };
        if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return { value: { err: null } };
        if (lastValidBlockHeight && (await conn.getBlockHeight('confirmed')) > lastValidBlockHeight) {
          const ult = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value?.[0];
          if (ult?.err) return { value: { err: ult.err } };
          if (ult?.confirmationStatus) return { value: { err: null } };
          throw new Error(`transação expirou sem confirmar (${sig})`);
        }
      } catch (e) { if (/expirou/.test(e.message)) throw e; }
      await new Promise((r) => setTimeout(r, 1500));
      if (raw) conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    }
    throw new Error(`sem confirmação em 90 s (${sig}); confira na carteira`);
  }
  const headers = { 'x-api-key': jupKey, 'Content-Type': 'application/json' };
  const me = wallet.publicKey.toBase58();
  // Venda só na carteira vigiada pelo Faro: se a chave for de outra carteira, não vende nada
  const watched = (cfg?.carteira?.enderecoPublico || '').trim();
  const mine = !!watched && watched === me;
  const canSell = sellOn && mine;
  const canTakeProfit = profitOn && mine;
  const canWatch = watchOn && mine;
  if ((sellOn || profitOn || watchOn) && !mine) log('Venda automática NÃO ativada: a chave SOLANA_PRIVATE_KEY não é da carteira vigiada (FARO_WALLET).', true);
  if (canTakeProfit) log(`Venda no lucro LIGADA (posições abaixo de US$ ${cfg.venda.lucro.ateUsd}, vende 100% com +${cfg.venda.lucro.alvoPct}%)`);
  if (buyOn) log(`Compra automática LIGADA (carteira ${me.slice(0, 6)}...)`);
  if (canSell) log(`Venda automática por golpe LIGADA (carteira ${me.slice(0, 6)}...)`);

  // 30/12 23:20 (Kerah: "e se a Jupiter cair?"): cotação e transação com tempo limite (antes uma resposta que não vinha segurava a venda por minutos) e duas
  // entradas da Jupiter: a da chave e, se ela recusar ou não responder (cota, chave, queda), a gratuita
  const pedir = async (u, o, ms) => { const r = await fetch(u, { ...o, signal: AbortSignal.timeout(ms) }), x = await r.text(); try { return JSON.parse(x); } catch { throw new Error(`Jupiter fora do ar (${r.status})`); } };
  async function montar(consulta, corpo, { nome, conferir = null, soRapido = false }) {
    const t0 = Date.now(); let erro = null;
    for (const [base, h] of [[JUP, headers], ['https://lite-api.jup.ag/swap/v1', { 'Content-Type': 'application/json' }]]) {
      if (erro && soRapido && Date.now() - t0 > 5000) break; // compra: preço velho não serve
      try {
        const quote = await pedir(`${base}/quote?${consulta}`, { headers: h }, 6000); if (!quote?.outAmount) throw new Error(`Jupiter sem rota${nome === 'venda' ? ' para vender' : ''}: ${JSON.stringify(quote).slice(0, 160)}`);
        if (conferir) conferir(quote);
        const swap = await pedir(`${base}/swap`, { method: 'POST', headers: h, body: JSON.stringify({ quoteResponse: quote, ...corpo }) }, 8000); if (!swap?.swapTransaction) throw new Error(`Jupiter não montou a ${nome}: ${JSON.stringify(swap).slice(0, 160)}`);
        return { quote, swap };
      } catch (e) { if (e.fim) throw e; erro ||= e; }
    }
    throw erro;
  }
  // Venda de reserva fora da Jupiter (PumpPortal, só moedas da pump.fun; cobra 0,5%). Ela devolve a transação pronta e quem assina somos nós, então antes a
  // transação é conferida: só programas conhecidos, nada de transferir ou autorizar moeda, e a simulação precisa mostrar SOL ENTRANDO na carteira
  const PROGS = new Set(['ComputeBudget111111111111111111111111111111', '11111111111111111111111111111111', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA']);
  async function prepararReserva(mint, frac) {
    const r = await fetch('https://pumpportal.fun/api/trade-local', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000), body: JSON.stringify({ publicKey: me, action: 'sell', mint, amount: `${Math.round(Math.min(1, frac) * 10000) / 100}%`, denominatedInSol: 'false', slippage: cfg?.venda?.slippageMaxPct ?? 30, priorityFee: 0.001, pool: 'auto' }) });
    if (r.status !== 200) throw new Error(`PumpPortal ${r.status}`);
    const tx = VersionedTransaction.deserialize(new Uint8Array(await r.arrayBuffer())), mot = reservaRuim(tx, me, PROGS); if (mot) throw new Error(`transação da reserva recusada: ${mot}`);
    const antes = await conn.getBalance(wallet.publicKey), s = (await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, accounts: { encoding: 'base64', addresses: [me] } })).value;
    if (s.err) throw new Error(`simulação falhou: ${JSON.stringify(s.err).slice(0, 120)}`); const ganho = ((s.accounts?.[0]?.lamports ?? 0) - antes) / LAMPORTS_PER_SOL; if (!(ganho > 0)) throw new Error(`simulação não trouxe SOL (${ganho.toFixed(5)})`);
    return { tx, ganho };
  }
  async function buy(mint, teto = null, { taxaMax = 2_000_000 } = {}) { // taxaMax (01/01/2027): compra de US$ 1 não pode pagar taxa de prioridade de compra grande
    const c = cfg.compra;
    const lamports = Math.round(c.solPorCompra * LAMPORTS_PER_SOL);
    const balance = await conn.getBalance(wallet.publicKey);
    if (balance < lamports + 0.01 * LAMPORTS_PER_SOL) throw new Error('Saldo de SOL insuficiente na carteira do robô');

    let impact = 0;
    const { quote, swap } = await montar(`inputMint=${SOL_MINT}&outputMint=${mint}&amount=${lamports}&slippageBps=${Math.round(c.slippagePct * 100)}`,
      { userPublicKey: me, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: taxaMax, priorityLevel: 'high' } } },
      { nome: 'compra', soRapido: true, conferir: (q) => { impact = Number(q.priceImpactPct || 0) * 100; if (impact > c.impactoPrecoMaxPct) throw Object.assign(new Error(`Impacto no preço alto demais (${impact.toFixed(1)}%)`), { fim: true }); const caro = acimaDoTeto(q.outAmount, lamports, teto); if (caro) throw Object.assign(new Error(caro), { fim: true, caro: true }); } });

    const tx = VersionedTransaction.deserialize(Buffer.from(swap.swapTransaction, 'base64'));
    tx.sign([wallet]);
    const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
    const conf = await confirmar(sig, swap.lastValidBlockHeight, tx.serialize());
    if (conf?.value?.err) throw new Error(`Transação falhou: ${JSON.stringify(conf.value.err)}`);
    return { sig, outAmount: quote.outAmount, impact };
  }

  // Vende TUDO o que a carteira tem dessa moeda, por qualquer preço que a Jupiter conseguir (em golpe, sair é o que importa)
  // 04/12 (Jeff): venda urgente (stops e golpe) usa o deslize fixo do quote, sem a "slippage dinâmica" da Jupiter, e
  // manda sem a simulação prévia. Na queda rápida a dinâmica calculava um deslize pequeno e a venda falhava ("Simulation failed")
  async function sellAll(mint, frac = 1, { urgente = false, taxaMax = 5_000_000 } = {}) {
    let raw = 0n;
    const { PublicKey } = await import('@solana/web3.js');
    for (const r of await Promise.all(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'].map((id) => conn.getParsedTokenAccountsByOwner(wallet.publicKey, { programId: new PublicKey(id) }))))
      for (const a of r.value) { const i = a.account.data.parsed.info; if (i.mint === mint) raw += BigInt(i.tokenAmount.amount); }
    if (raw === 0n) return { sig: null, nada: true };
    if (frac > 0 && frac < 1) raw = (raw * BigInt(Math.round(frac * 10000))) / 10000n; // venda em partes (realização em escada)
    const slip = Math.round((cfg?.venda?.slippageMaxPct ?? 30) * 100);
    let quote, swap; try { ({ quote, swap } = await montar(`inputMint=${mint}&outputMint=${SOL_MINT}&amount=${raw}&slippageBps=${slip}`, { userPublicKey: me, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, dynamicSlippage: !urgente,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: urgente ? taxaMax : Math.min(taxaMax, 3_000_000), priorityLevel: 'veryHigh' } } }, { nome: 'venda' })); } catch (e) {
      if (cfg?.venda?.reservaPumpPortal !== true) throw e; // só liga com o sim dela
      const { tx, ganho } = await prepararReserva(mint, frac).catch((x) => { throw new Error(`${e.message}; reserva: ${x.message}`); }); tx.sign([wallet]); log(`Jupiter fora (${e.message.slice(0, 80)}); vendendo pela reserva`);
      const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3, skipPreflight: true }), conf = await confirmar(sig, null, tx.serialize()); if (conf?.value?.err) throw new Error(`Venda de reserva falhou: ${JSON.stringify(conf.value.err)}`); return { sig, outSol: ganho, reserva: true };
    }
    if (urgente) { // 31/12: insiste na hora (durag)
      let pronta = { quote, swap }; const pedido = `inputMint=${mint}&outputMint=${SOL_MINT}&amount=${raw}&slippageBps=${slip}`;
      const enviar = async () => { const { quote: q, swap: w } = pronta || await montar(pedido, { userPublicKey: me, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, dynamicSlippage: false, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: taxaMax, priorityLevel: 'veryHigh' } } }, { nome: 'venda' }); pronta = null;
        const t = VersionedTransaction.deserialize(Buffer.from(w.swapTransaction, 'base64')); t.sign([wallet]); const bin = t.serialize(); return { sig: await conn.sendRawTransaction(bin, { maxRetries: 3, skipPreflight: true }), bin, quote: q, altura: w.lastValidBlockHeight, min: Number(q.otherAmountThreshold) || Number(q.outAmount) * (1 - slip / 10000) }; };
      const x = await insistir({ enviar, umaSo: !(frac >= 1), log: (m) => log(`Venda: ${m}`), status: async (S) => (await conn.getSignatureStatuses(S)).value, reenviar: (o) => { conn.sendRawTransaction(o.bin, { skipPreflight: true, maxRetries: 0 }).catch(() => {}); },
        cotar: async () => Number((await pedir(`${JUP}/quote?${pedido}`, { headers }, 4000))?.outAmount) || 0, venceu: async (o) => !!o.altura && (await conn.getBlockHeight('confirmed')) > o.altura + 5 });
      return { sig: x.sig, outSol: Number(x.quote.outAmount) / LAMPORTS_PER_SOL, ordens: x.ordens };
    }
    const tx = VersionedTransaction.deserialize(Buffer.from(swap.swapTransaction, 'base64'));
    tx.sign([wallet]);
    const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3, skipPreflight: false });
    const conf = await confirmar(sig, swap.lastValidBlockHeight, tx.serialize());
    if (conf?.value?.err) throw new Error(`Venda falhou na blockchain: ${JSON.stringify(conf.value.err)}`);
    return { sig, outSol: Number(quote.outAmount) / LAMPORTS_PER_SOL };
  }

  // 30/12 17:13 (Kerah: "esperar 60 segundos pode ser desastroso"): quanto a Jupiter pagaria AGORA por tudo o que a carteira tem da moeda. É a mesma
  // consulta da venda, com a chave, então vale como preço quando a leitura gratuita falha. Não vende nada. O saldo fica guardado 60 s
  const saldoCot = new Map();
  async function cotarVenda(mint) {
    let b = saldoCot.get(mint);
    if (!b || Date.now() - b.at > 60000) { let raw = 0n, dec = 6; for (const programId of ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']) { const r = await conn.getParsedTokenAccountsByOwner(wallet.publicKey, { programId: new (await import('@solana/web3.js')).PublicKey(programId) }); for (const a of r.value) { const i = a.account.data.parsed.info; if (i.mint === mint) { raw += BigInt(i.tokenAmount.amount); dec = i.tokenAmount.decimals ?? dec; } } } b = { at: Date.now(), raw, dec }; if (raw > 0n) saldoCot.set(mint, b); }
    if (b.raw === 0n) return null; const q = await (await fetch(`${JUP}/quote?inputMint=${mint}&outputMint=${SOL_MINT}&amount=${b.raw}&slippageBps=3000`, { headers, signal: AbortSignal.timeout(5000) })).json();
    if (!q?.outAmount) return null; const outSol = Number(q.outAmount) / LAMPORTS_PER_SOL, qtd = Number(b.raw) / 10 ** b.dec; return outSol > 0 && qtd > 0 ? { outSol, solPorMoeda: outSol / qtd } : null;
  }

  // Fecha contas de moeda que ficaram zeradas e devolve o "aluguel" para a carteira (~0,0015 a 0,002 SOL cada).
  // A compra cria a conta, a venda não fecha (16/11: 15 contas, 0,0227 SOL parados). O programa de tokens só deixa
  // fechar conta com saldo zero, então isso nunca mexe em moeda que você tem.
  async function closeEmpty(max = 10, skip = new Set()) {
    const W3 = await import('@solana/web3.js');
    const empty = [];
    for (const programId of ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']) {
      const prog = new W3.PublicKey(programId);
      const r = await conn.getParsedTokenAccountsByOwner(wallet.publicKey, { programId: prog });
      for (const a of r.value) {
        const amt = a.account.data.parsed.info.tokenAmount?.amount;
        if (amt === '0' && !skip.has(a.pubkey.toBase58())) empty.push({ pubkey: a.pubkey, prog, lamports: a.account.lamports });
      }
    }
    const todo = empty.slice(0, max);
    let closed = 0, sol = 0, failed = 0; const bad = [];
    const ix = (x) => new W3.TransactionInstruction({ programId: x.prog, data: Buffer.from([9]), // 9 = CloseAccount
      keys: [{ pubkey: x.pubkey, isSigner: false, isWritable: true }, { pubkey: wallet.publicKey, isSigner: false, isWritable: true }, { pubkey: wallet.publicKey, isSigner: true, isWritable: false }] });
    const send = async (list) => {
      const tx = new W3.Transaction().add(...list.map(ix)); tx.feePayer = wallet.publicKey;
      // 10/12: sem WebSocket (a Alchemy recusa); confirma perguntando o status, igual compra e venda
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
      tx.recentBlockhash = blockhash; tx.sign(wallet);
      const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
      const conf = await confirmar(sig, lastValidBlockHeight);
      if (conf?.value?.err) throw new Error(`fechar contas falhou: ${JSON.stringify(conf.value.err)}`);
      closed += list.length; sol += list.reduce((a, x) => a + x.lamports, 0) / LAMPORTS_PER_SOL;
    };
    for (let i = 0; i < todo.length; i += 5) {
      const chunk = todo.slice(i, i + 5);
      try { await send(chunk); }
      catch { for (const x of chunk) { try { await send([x]); } catch { failed++; bad.push(x.pubkey.toBase58()); } } } // uma conta com problema não trava as outras
    }
    return { closed, sol, failed, bad, left: empty.length - closed - failed };
  }

  return {
    // 07/12: saldo de SOL da carteira do robô (trava da banca da compra automática)
    saldoSol: async () => (await conn.getBalance(wallet.publicKey)) / LAMPORTS_PER_SOL,
    // 07/12: moedas com saldo na carteira do robô (para contar as operações abertas, inclusive as que ela vendeu à mão)
    moedasNaCarteira: async () => {
      const W3 = await import('@solana/web3.js'), set = new Set();
      for (const programId of ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']) {
        const r = await conn.getParsedTokenAccountsByOwner(wallet.publicKey, { programId: new W3.PublicKey(programId) });
        for (const a of r.value) { const i = a.account.data.parsed.info; if (i.tokenAmount?.amount && i.tokenAmount.amount !== '0') set.add(i.mint); }
      }
      return set;
    },
    canBuy: buyOn,
    // 06/12: compra direta de uma moeda (compra automática das carteiras seguidas, scanner/seguir-auto.mjs)
    comprar: buyOn && mine ? buy : null,
    canClean: mine && cfg?.venda?.fecharContasVazias !== false,
    closeEmpty,
    canSell,
    canTakeProfit,
    canWatch,
    cotarVenda,
    ensaiarReserva: async (mint) => (await prepararReserva(mint, 1)).ganho, // monta e simula a venda de reserva, sem assinar nem enviar
    sellAll,
    // Compra no sinal de boa entrada. limits vem de buyLimits(): posições abertas, compras do dia e perda do dia
    async maybeBuy(candidates, state, cfg2, log2, limits) {
      if (!buyOn || !mine) return [];
      const c = cfg2.compra;
      const out = [];
      if (limits.stopped) { log2('Compra automática: perda máxima do dia atingida, sem novas compras hoje'); return out; }
      let room = limits.room;
      for (const t of candidates) {
        if (room <= 0) { log2(`Compra automática: limite atingido (${limits.open} abertas de ${limits.maxOpen}, ${limits.today} compras hoje de ${limits.maxDay})`); break; }
        if (limits.bought.has(t.mint) && !limits.reentryOk?.has(t.mint)) continue;
        try {
          const r = await buy(t.mint);
          room--;
          out.push({ at: Date.now(), mint: t.mint, symbol: t.symbol, sol: c.solPorCompra, priceUsd: t.priceUsd, sig: r.sig, ok: true, auto: true, sinal: t.sinal?.msg });
          log2(`COMPROU ${t.symbol} no sinal de boa ${t.reentry ? 'reentrada' : 'entrada'}: ${c.solPorCompra} SOL (tx ${r.sig.slice(0, 8)}...)`);
        } catch (e) {
          out.push({ at: Date.now(), mint: t.mint, symbol: t.symbol, sol: c.solPorCompra, ok: false, auto: true, erro: e.message });
          log2(`Compra de ${t.symbol} falhou: ${e.message}`, true);
        }
      }
      return out;
    },
  };
}
