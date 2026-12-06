// 06/12 (pedido da Kerah): compra automática nas moedas que as carteiras seguidas compram ("Compraram agora").
// Roda dentro do laço ao vivo (scanner/ao-vivo.mjs, a cada 15 s). Compra quando:
//   - uma carteira seguida comprou há no máximo compraHaMaxSeg segundos (entrada rápida)
//   - a moeda tem minComprasM5 compras ou mais nos últimos 5 min e market cap de minMcapUsd ou mais (filtro do painel)
//   - a automação ainda não comprou essa moeda (nunca repete a entrada)
// Valor: usd por compra (em SOL pelo preço da Jupiter). Depois de maxOperacoes compras, pausa sozinha e avisa.
// Saída: a vigia trata essas moedas como compra do perfil Radar de carteira seguida (stop de -15% sobre a entrada,
// stop móvel a partir de +50% com queda de 25% do topo, metade em +100%), mesmo com outro perfil ligado.
// Registro em seguir-auto.json (compras, tentativas e pausa), que a vigia lê a cada minuto.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { getTrades } from './api.mjs';
import { fluxoDinheiro } from './analyze.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
export const ARQ_AUTO = path.join(DIR, 'seguir-auto.json');
const SOL_MINT = 'So11111111111111111111111111111111111111112';

export async function lerAuto() {
  try { return JSON.parse(await readFile(ARQ_AUTO, 'utf8')); } catch { return { compras: [], tentativas: [], pausado: false }; }
}
async function gravarAuto(j) { await mkdir(DIR, { recursive: true }); const tmp = ARQ_AUTO + '.tmp'; await writeFile(tmp, JSON.stringify(j, null, 1)); await rename(tmp, ARQ_AUTO); }

// Mints que a automação comprou (para a vigia aplicar as regras de carteira seguida)
export async function mintsAuto() { return new Set((await lerAuto()).compras.filter((c) => c.ok).map((c) => c.mint)); }

async function precoSol() {
  const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${SOL_MINT}`, { signal: AbortSignal.timeout(5000) });
  const j = await r.json(); const v = Number(j?.[SOL_MINT]?.usdPrice);
  if (!(v > 0)) throw new Error('sem preço do SOL');
  return v;
}

// Escolhe as candidatas entre as compras novas das carteiras. Pura (sem rede), para testar
export function candidatas(novas, info, auto, A, now = Date.now()) {
  const ja = new Set([...(auto.compras || []).map((c) => c.mint), ...(auto.tentativas || []).filter((c) => now - c.at < 10 * 60000).map((c) => c.mint)]);
  const out = [], motivos = [];
  for (const c of [...novas].sort((a, b) => b.at - a.at)) {
    if (ja.has(c.mint) || out.some((x) => x.mint === c.mint)) continue;
    const i = info[c.mint] || {}, nome = i.symbol || c.mint.slice(0, 6);
    const ha = (now - c.at) / 1000;
    if (ha > (A.compraHaMaxSeg ?? 120)) { motivos.push(`${nome}: compra da carteira há ${Math.round(ha)} s`); continue; }
    if (!((i.buys5 ?? 0) >= (A.minComprasM5 ?? 50))) { motivos.push(`${nome}: ${i.buys5 ?? '?'} compras em 5 min (pede ${A.minComprasM5 ?? 50})`); continue; }
    if (!((i.mcap ?? 0) >= (A.minMcapUsd ?? 5000))) { motivos.push(`${nome}: market cap ${i.mcap ? `US$ ${Math.round(i.mcap)}` : '?'} (pede US$ ${A.minMcapUsd ?? 5000})`); continue; }
    out.push({ ...c, symbol: nome, mcap: i.mcap, buys5: i.buys5, sells5: i.sells5, pair: i.pair });
  }
  return { out, motivos };
}

export async function autoComprar({ novas, info, cfg, trader, log, avisar }) {
  const A = cfg.seguir?.compraAuto || {};
  if (!A.ligado || !novas.length) return;
  const auto = await lerAuto(); auto.compras = auto.compras || []; auto.tentativas = auto.tentativas || [];
  const feitas = auto.compras.filter((c) => c.ok).length, max = A.maxOperacoes ?? 10;
  if (auto.pausado || feitas >= max) return;
  const { out, motivos } = candidatas(novas, info, auto, A);
  for (const m of motivos) log(`compra auto (carteiras): não comprou ${m}`);
  if (!out.length) return;
  if (!trader?.comprar) { log('compra auto (carteiras): compra automática desligada ou sem a chave do robô; nada comprado'); return; }
  let solUsd;
  try { solUsd = await precoSol(); } catch (e) { log(`compra auto (carteiras): ${e.message}; nada comprado`); return; }
  for (const c of out) {
    if (auto.compras.filter((x) => x.ok).length >= max) break;
    const usd = A.usd ?? 3, sol = +(usd / solUsd).toFixed(4);
    cfg.compra.solPorCompra = sol; // o trader lê o valor da compra daqui
    const reg = { mint: c.mint, symbol: c.symbol, carteira: c.apelido, at: Date.now(), usd, sol, mcap: c.mcap, buys5: c.buys5, atrasoSeg: Math.round((Date.now() - c.at) / 1000) };
    try {
      const r = await trader.comprar(c.mint);
      Object.assign(reg, { ok: true, sig: r.sig, sells5: c.sells5 });
      // 06/12 (pedido da Kerah): só para medir depois. Dinheiro que entrou x saiu (1 e 5 min) na hora da compra.
      // Não muda a decisão de comprar. Sem as negociações (GeckoTerminal em pausa), fica só a contagem do DexScreener
      try {
        const tr = c.pair ? await getTrades(c.pair) : null;
        const f1 = fluxoDinheiro(tr, Date.now(), 1), f5 = fluxoDinheiro(tr, Date.now(), 5);
        if (f1) reg.fluxo1 = f1; if (f5) reg.fluxo5 = f5;
      } catch (e) { reg.fluxoErro = e.message.slice(0, 80); }
      auto.compras.push(reg);
      const n = auto.compras.filter((x) => x.ok).length;
      const fx = (f, m) => f ? `${m} min: entrou US$ ${f.compraUsd} (${f.nC}) x saiu US$ ${f.vendaUsd} (${f.nV}), saldo ${f.saldoUsd >= 0 ? '+' : ''}${f.saldoUsd}` : `${m} min: sem dado`;
      log(`COMPRA AUTO (carteiras) ${n}/${max}: ${c.symbol} por US$ ${usd} (${sol} SOL), ${reg.atrasoSeg} s depois da ${c.apelido}; ${c.buys5} compras x ${c.sells5} vendas em 5 min, mcap US$ ${Math.round(c.mcap)} (tx ${r.sig.slice(0, 8)}...)`);
      log(`COMPRA AUTO (carteiras) ${n}/${max} dinheiro na entrada de ${c.symbol}: ${fx(reg.fluxo1, 1)} | ${fx(reg.fluxo5, 5)}${reg.fluxoErro ? ` (${reg.fluxoErro})` : ''}`);
      await avisar?.({ titulo: `Robô comprou ${c.symbol} (${n}/${max})`, texto: `US$ ${usd}, seguindo a ${c.apelido}. Stop de -15%, stop móvel a partir de +50%.`, mint: c.mint, chave: `seg-auto-${c.mint}` }).catch(() => {});
    } catch (e) {
      Object.assign(reg, { ok: false, erro: e.message });
      auto.tentativas = [...auto.tentativas, reg].slice(-50);
      log(`compra auto (carteiras): compra de ${c.symbol} falhou: ${e.message}`);
    }
    await gravarAuto(auto);
  }
  if (auto.compras.filter((x) => x.ok).length >= max && !auto.pausado) {
    auto.pausado = true; auto.pausadoAt = Date.now(); await gravarAuto(auto);
    log(`compra auto (carteiras): ${max} operações feitas. PAUSADA até a Kerah revisar`);
    await avisar?.({ titulo: 'Compra automática das carteiras pausada', texto: `As ${max} operações de teste foram feitas. Agora é ver o resultado e ajustar.`, chave: `seg-auto-pausa-${auto.pausadoAt}` }).catch(() => {});
  }
}
