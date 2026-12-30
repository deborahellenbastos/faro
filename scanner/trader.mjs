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

  async function buy(mint) {
    const c = cfg.compra;
    const lamports = Math.round(c.solPorCompra * LAMPORTS_PER_SOL);
    const balance = await conn.getBalance(wallet.publicKey);
    if (balance < lamports + 0.01 * LAMPORTS_PER_SOL) throw new Error('Saldo de SOL insuficiente na carteira do robô');

    const qUrl = `${JUP}/quote?inputMint=${SOL_MINT}&outputMint=${mint}&amount=${lamports}&slippageBps=${Math.round(c.slippagePct * 100)}`;
    const quote = await (await fetch(qUrl, { headers })).json();
    if (!quote?.outAmount) throw new Error(`Jupiter sem rota: ${JSON.stringify(quote).slice(0, 200)}`);
    const impact = Number(quote.priceImpactPct || 0) * 100;
    if (impact > c.impactoPrecoMaxPct) throw new Error(`Impacto no preço alto demais (${impact.toFixed(1)}%)`);

    const swap = await (await fetch(`${JUP}/swap`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: wallet.publicKey.toBase58(),
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 2_000_000, priorityLevel: 'high' } },
      }),
    })).json();
    if (!swap?.swapTransaction) throw new Error(`Jupiter não montou a transação: ${JSON.stringify(swap).slice(0, 200)}`);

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
  async function sellAll(mint, frac = 1, { urgente = false } = {}) {
    let raw = 0n;
    for (const programId of ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']) {
      const r = await conn.getParsedTokenAccountsByOwner(wallet.publicKey, { programId: new (await import('@solana/web3.js')).PublicKey(programId) });
      for (const a of r.value) { const i = a.account.data.parsed.info; if (i.mint === mint) raw += BigInt(i.tokenAmount.amount); }
    }
    if (raw === 0n) return { sig: null, nada: true };
    if (frac > 0 && frac < 1) raw = (raw * BigInt(Math.round(frac * 10000))) / 10000n; // venda em partes (realização em escada)
    const slip = Math.round((cfg?.venda?.slippageMaxPct ?? 30) * 100);
    const quote = await (await fetch(`${JUP}/quote?inputMint=${mint}&outputMint=${SOL_MINT}&amount=${raw}&slippageBps=${slip}`, { headers })).json();
    if (!quote?.outAmount) throw new Error(`Jupiter sem rota para vender: ${JSON.stringify(quote).slice(0, 160)}`);
    const swap = await (await fetch(`${JUP}/swap`, {
      method: 'POST', headers,
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: me, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, dynamicSlippage: !urgente,
        prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: urgente ? 5_000_000 : 3_000_000, priorityLevel: 'veryHigh' } } }),
    })).json();
    if (!swap?.swapTransaction) throw new Error(`Jupiter não montou a venda: ${JSON.stringify(swap).slice(0, 160)}`);
    const tx = VersionedTransaction.deserialize(Buffer.from(swap.swapTransaction, 'base64'));
    tx.sign([wallet]);
    const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3, skipPreflight: urgente });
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
