// 14/12 (pedido da Kerah): ANÁLISE DO DEV PELA BLOCKCHAIN, sem depender de pump.fun, RugCheck ou outra ferramenta.
// Nos 8 sinais de 13/12 a pump.fun e o RugCheck não tinham dado nenhum do dev das moedas novas. Aqui tudo sai do RPC:
//   - dev: quem assinou a 1ª transação da moeda (a criação);
//   - compra no lançamento: quanto do total o dev ficou na transação de criação (na pump.fun a criação já compra);
//   - agora: quanto o dev ainda segura;
//   - escondido: moedas que o dev TRANSFERIU (sem receber SOL) para outras carteiras, e quanto elas seguram hoje;
//   - família: carteiras que o dev abasteceu de SOL na hora antes do lançamento e que seguram a moeda hoje (bundles);
//   - vendeu: se o dev vendeu (recebeu SOL ao soltar moedas).
// Devolve os números e um veredito (ok ou não) com os motivos. Os limites ficam no config, bloco forca.devRede.
const PADRAO = { escondidoMaxPct: 2, familiaMaxPct: 8, devAgoraMaxPct: 10, compraGrandePct: 10, abasteceJanelaMin: 60, maxTx: 40 };

const pct = (x, sup) => (sup > 0 ? +((x / sup) * 100).toFixed(2) : null);

export async function saldoDe(rpc, dono, mint) {
  const r = await rpc('getTokenAccountsByOwner', [dono, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  return (r?.value || []).reduce((a, x) => a + Number(x.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0), 0);
}

async function primeiraTx(rpc, endereco, paginas = 6) {
  let antes = null, ultima = null;
  for (let i = 0; i < paginas; i++) {
    const sigs = (await rpc('getSignaturesForAddress', [endereco, antes ? { limit: 1000, before: antes } : { limit: 1000 }])) || [];
    if (!sigs.length) break;
    ultima = sigs[sigs.length - 1]; antes = ultima.signature;
    if (sigs.length < 1000) return ultima;
  }
  return null; // 22/12: não chegou à criação (moeda com transações demais): antes devolvia uma transação do meio e o "dev" era um comprador qualquer
}

const txOpts = { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }; // 14/12: já existem transações versão 1
const chave = (k) => (k?.pubkey || k);
const tokensDe = (lst, mint, dono) => (lst || []).filter((b) => b.mint === mint && b.owner === dono).reduce((a, b) => a + Number(b.uiTokenAmount?.uiAmount || 0), 0);

// devConhecido: criador que o RugCheck ou a pump.fun já informou, usado quando a criação não dá para alcançar
export async function analisarDev(mint, rpc, cfg = {}, devConhecido = null) {
  const P = { ...PADRAO, ...cfg };
  const out = { mint, dev: null, ok: true, motivos: [], resumo: '' };
  const sup = Number((await rpc('getTokenSupply', [mint]))?.value?.uiAmount || 0);
  out.supply = sup;
  // 1. Criação e dev
  const prim = await primeiraTx(rpc, mint);
  if (!prim && !devConhecido) { out.ok = false; out.motivos.push('não achei a criação da moeda'); return out; }
  const txc = prim ? await rpc('getTransaction', [prim.signature, txOpts]) : null;
  const dev = chave(txc?.transaction?.message?.accountKeys?.find((k) => k.signer)) || devConhecido;
  if (!dev) { out.ok = false; out.motivos.push('dev desconhecido (sem dados)'); return out; }
  out.dev = dev; out.criadaEm = (txc?.blockTime || prim?.blockTime || 0) * 1000;
  // 2. Compra no lançamento e saldo agora
  out.compraInicialPct = txc ? pct(tokensDe(txc.meta?.postTokenBalances, mint, dev), sup) : null;
  out.agoraPct = pct(await saldoDe(rpc, dev, mint), sup);
  // 3. Transações do dev: transferências (escondido), vendas e abastecimento antes do lançamento
  const sigsDev = ((await rpc('getSignaturesForAddress', [dev, { limit: 200 }])) || []).filter((s) => !s.err);
  const destinos = new Set(), abastecidas = new Set();
  let vendeu = 0, transferiu = 0, lidas = 0;
  const janela = P.abasteceJanelaMin * 60;
  const relevantes = sigsDev.filter((s) => (s.blockTime || 0) >= (out.criadaEm / 1000) - janela).slice(0, P.maxTx);
  for (const s of relevantes) {
    const tx = await rpc('getTransaction', [s.signature, txOpts]).catch(() => null);
    if (!tx?.meta) continue; lidas++;
    const keys = tx.transaction?.message?.accountKeys || [], iDev = keys.findIndex((k) => chave(k) === dev);
    const dSol = iDev >= 0 ? (tx.meta.postBalances[iDev] - tx.meta.preBalances[iDev]) / 1e9 : 0;
    const saiu = tokensDe(tx.meta.preTokenBalances, mint, dev) - tokensDe(tx.meta.postTokenBalances, mint, dev);
    if (saiu > 0) {
      const receberam = (tx.meta.postTokenBalances || []).filter((b) => b.mint === mint && b.owner !== dev && Number(b.uiTokenAmount?.uiAmount || 0) > tokensDe(tx.meta.preTokenBalances, mint, b.owner)).map((b) => b.owner);
      if (dSol > 0.002) vendeu += saiu; // recebeu SOL: venda
      else if (receberam.length) { transferiu += saiu; receberam.forEach((d) => destinos.add(d)); }
    }
    // SOL do dev para outras carteiras na hora antes do lançamento (instruções de transferência do sistema)
    if ((s.blockTime || 0) * 1000 <= out.criadaEm + 60000) {
      for (const ins of [...(tx.transaction?.message?.instructions || []), ...((tx.meta.innerInstructions || []).flatMap((x) => x.instructions || []))]) {
        const inf = ins?.parsed?.info;
        if (ins?.program === 'system' && ins?.parsed?.type === 'transfer' && inf?.source === dev && inf?.destination && inf.destination !== dev && Number(inf.lamports || 0) >= 0.05e9) abastecidas.add(inf.destination);
      }
    }
  }
  out.txLidas = lidas;
  out.vendeuPct = pct(vendeu, sup); out.transferiuPct = pct(transferiu, sup);
  // 4. Quanto os destinos e as abastecidas seguram hoje
  let escondido = 0, familia = 0;
  for (const d of [...destinos].slice(0, 15)) escondido += await saldoDe(rpc, d, mint).catch(() => 0);
  for (const a of [...abastecidas].filter((x) => !destinos.has(x)).slice(0, 20)) familia += await saldoDe(rpc, a, mint).catch(() => 0);
  out.escondidoPct = pct(escondido, sup); out.destinos = destinos.size; out.destinosLista = [...destinos].slice(0, 15);
  out.familiaPct = pct(familia, sup); out.abastecidas = abastecidas.size; out.abastecidasLista = [...abastecidas].filter((x) => !destinos.has(x)).slice(0, 20);
  // 5. Veredito
  if (out.escondidoPct >= P.escondidoMaxPct) { out.ok = false; out.motivos.push(`dev transferiu moedas para ${destinos.size} carteira(s) que seguram ${out.escondidoPct}%`); }
  if (out.familiaPct >= P.familiaMaxPct) { out.ok = false; out.motivos.push(`${abastecidas.size} carteira(s) abastecidas pelo dev antes do lançamento seguram ${out.familiaPct}%`); }
  if (out.agoraPct >= P.devAgoraMaxPct) { out.ok = false; out.motivos.push(`dev ainda segura ${out.agoraPct}%`); }
  const partes = [
    `dev comprou ${out.compraInicialPct ?? '?'}% no lançamento${out.compraInicialPct >= P.compraGrandePct ? ' (grande)' : ''}`,
    `segura ${out.agoraPct ?? '?'}% agora`,
    out.vendeuPct > 0 ? `vendeu ${out.vendeuPct}%` : 'não vendeu',
    destinos.size ? `transferiu para ${destinos.size} carteira(s), que seguram ${out.escondidoPct}%` : 'nada transferido',
    abastecidas.size ? `abasteceu ${abastecidas.size} carteira(s), que seguram ${out.familiaPct}%` : 'sem carteiras abastecidas',
  ];
  out.resumo = partes.join(', ');
  return out;
}

// 14/12: quanto o dev, as carteiras escondidas e a família seguram agora (para acompanhar se estão vendendo)
export async function seguramAgora(mint, rpc, a) {
  const lista = [a.dev, ...(a.destinosLista || []), ...(a.abastecidasLista || [])].filter(Boolean);
  let t = 0; for (const w of lista) t += await saldoDe(rpc, w, mint).catch(() => 0);
  return a.supply > 0 ? +((t / a.supply) * 100).toFixed(2) : null;
}
