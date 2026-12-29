// 13/12 (pedido da Kerah): CARTEIRAS EM PROVA (🧪). Só simulação, nenhuma compra real.
//
// A ⭐ (candidata a cópia) não vem mais direto da análise do Dexploit: o lucro que a carteira teve não é o lucro que a
// gente teria copiando (atraso, preço pior, saída nossa). Então toda carteira seguida com 🧪 no início do nome tem a
// cópia SIMULADA aqui: quando ela compra, abre uma operação no preço de agora (DexScreener); fecha quando ela vende,
// no stop de -stopPct%, no stop móvel de trailPct% do topo depois de +trailAPartirPct%, ou no limite de limiteMin min.
// Depois de minOperacoes operações fechadas e minDias dias em prova:
//   - média por operação >= aprovaMediaPct e acerto >= aprovaAcerto: ganha a ⭐ (troca o 🧪 pelo ⭐ no nome) e avisa;
//   - média <= reprovaMediaPct: perde o 🧪 (vira "XXXX (reprovada)") e avisa. Continua seguida, só não é mais testada.
// Tudo em prova.json (pasta de dados) e no arquivo da simulação (exporta-sim.mjs, chave "prova").
// Config: bloco "prova" no config.json ("ligado": false desliga).
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { lerSeguidas } from './manual.mjs';
import { getSolUsd } from './api.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ARQ = path.join(DIR, 'prova.json');
const PADRAO = { ligado: true, leituraSeg: 60, stopPct: 15, trailPct: 25, trailAPartirPct: 15, limiteMin: 120, minOperacoes: 10, minDias: 2, aprovaMediaPct: 3, aprovaAcerto: 0.4, reprovaMediaPct: -8, avisar: true, promove: false, porta: Number(process.env.FARO_PAINEL_PORTA || 8080) };
const EMOJI = '🧪';

async function ler() { try { return JSON.parse(await readFile(ARQ, 'utf8')); } catch { return { carteiras: {}, abertas: {}, at: 0 }; } }
async function gravar(j) { await mkdir(DIR, { recursive: true }); const tmp = ARQ + '.tmp'; await writeFile(tmp, JSON.stringify(j)); await rename(tmp, ARQ); }
const nomeBase = (ap) => String(ap || '').replace(/^🧪\s*/u, '').replace(/\s*\(em prova\)\s*$/, '').trim();

// 29/12 (Kerah aprovou tirar a limpo): a cópia ao vivo estava inflada. O preço do DexScreener chega atrasado em moeda nova, então a
// cópia "comprava" mais barato que a própria carteira: em 56 cópias de 14 dias, a cópia deu +42% e as carteiras, nas mesmas compras, -2%.
// Agora entra pelo MAIOR entre o DexScreener e o que ela pagou, e sai pelo MENOR entre o DexScreener e o que ela recebeu. Pool com
// menos de US$ 300 = liquidez sumiu: perde tudo, mesmo que o último preço pareça bom. As cópias antigas (sem v: 2) não contam mais
export const MEDIDA = 2, LIQ_MORTA = 300;
export const precoPago = (c, sol) => (c?.sol > 0 && c?.tokens > 0 && sol > 0 ? (c.sol / c.tokens) * sol : null);
const perto = (a, b) => a > 0 && b > 0 && a / b < 20 && b / a < 20;
export const pxEntrada = (dex, pago) => (perto(pago, dex) ? Math.max(dex, pago) : dex);
export const pxSaida = (dex, recebeu) => (perto(recebeu, dex) ? Math.min(dex, recebeu) : dex);
export const valem = (ops) => (ops || []).filter((o) => o.v === MEDIDA);
async function precos(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 30) {
    try {
      const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(i, i + 30).join(',')}`, { signal: AbortSignal.timeout(10000) });
      for (const p of (await r.json()) || []) {
        const m = p?.baseToken?.address; if (!m) continue;
        if (out[m] && out[m].liq >= (p.liquidity?.usd || 0)) continue;
        out[m] = { px: Number(p.priceUsd) || 0, liq: p.liquidity?.usd || 0, sym: p.baseToken.symbol, morta: !!p.liquidity && !((Number(p.liquidity.usd) || 0) >= LIQ_MORTA) };
      }
    } catch { /* tenta na próxima */ }
  }
  return out;
}

// 18/12: arquivo das seguidas tiradas da lista (fica no servidor, o painel não mostra)
export const ARQ_ARQUIVO = () => path.join(DIR, 'seguidas-arquivo.json');
export async function lerArquivo() { try { const a = JSON.parse(await readFile(ARQ_ARQUIVO(), 'utf8')); if (Array.isArray(a.carteiras)) return a; } catch { /* sem arquivo */ } return { carteiras: [], revisoes: [] }; }
export async function gravarArquivo(a) { await mkdir(DIR, { recursive: true }); const t = ARQ_ARQUIVO() + '.tmp'; await writeFile(t, JSON.stringify(a, null, 2)); await rename(t, ARQ_ARQUIVO()); }

async function renomear(P, endereco, apelido, log) {
  try {
    const r = await fetch(`http://127.0.0.1:${P.porta}/radar/seguir`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `https://127.0.0.1:${P.porta}` }, body: JSON.stringify({ endereco, apelido }), signal: AbortSignal.timeout(10000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(`HTTP ${r.status}`);
    return true;
  } catch (e) { log(`prova: não consegui renomear ${endereco.slice(0, 4)} (${e.message})`); return false; }
}

// Uma volta, chamada pelo laço ao vivo. novas/vendas = compras e vendas das seguidas nesta volta
export async function rodadaProva({ novas = [], vendas = [], cfg, log = console.log, avisar }) {
  const P = { ...PADRAO, ...(cfg?.prova || {}) };
  if (!P.ligado) return;
  const j = await ler(); j.carteiras ||= {}; j.abertas ||= {};
  const now = Date.now();
  let mudou = false;
  // 18/12 (pedido da Kerah): seguidas sem movimento na semana ou só perdendo saem da lista (não aparecem e não são vigiadas),
  // mas não se perdem: vão para seguidas-arquivo.json. Uma vez por semana a análise do Dexploit olha de novo
  // (scanner/dexploit-diario.mjs, revisarArquivo) e devolve as que voltaram a se movimentar e a ganhar
  { const AQ = cfg?.seguidasArquivo || {}; j.observarFeito ||= {};
    for (const pad of (AQ.arquivar || []).map(String)) {
      const chave = `arq:${pad}`; if (j.observarFeito[chave]) continue;
      const [ini, fimP] = pad.includes('...') ? pad.split('...') : [pad, pad];
      const casa = (e) => (pad.includes('...') ? e.startsWith(ini) && e.endsWith(fimP) : e === pad);
      const lista = await lerSeguidas(cfg?.seguir?.carteiras || []).catch(() => []);
      const w = lista.find((x) => x?.endereco && casa(x.endereco));
      if (!w) { j.observarFeito[chave] = now; mudou = true; continue; } // já saiu da lista
      const arq = await lerArquivo();
      if (!arq.carteiras.some((x) => x.endereco === w.endereco)) arq.carteiras.push({ ...w, arquivadaEm: now, motivo: AQ.motivos?.[pad] || AQ.motivo || 'sem movimento na semana ou só perdendo' });
      await gravarArquivo(arq);
      try {
        const r = await fetch(`http://127.0.0.1:${P.porta}/radar/seguir-remover`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `https://127.0.0.1:${P.porta}` }, body: JSON.stringify({ endereco: w.endereco }), signal: AbortSignal.timeout(10000) });
        const rj = await r.json().catch(() => ({})); if (!r.ok || !rj.ok) throw new Error(`HTTP ${r.status}`);
        j.observarFeito[chave] = now; mudou = true; log(`arquivo: ${w.apelido || w.endereco.slice(0, 4)} saiu das seguidas e foi para o arquivo`);
      } catch (e) { log(`arquivo: não consegui tirar ${w.endereco.slice(0, 4)} das seguidas (${e.message})`); }
    } }
  // 15/12 (pedido da Kerah): 👀 OBSERVAR = carteira só para acompanhar. Aparece no gráfico e no painel e tem a mesma cópia
  // simulada da prova (para ver se copiar daria lucro), mas nunca vira ⭐ sozinha, não compra e não avisa.
  // As de config observar.carteiras entram nas seguidas com 👀 uma vez
  const obs = (ap) => String(ap || '').trim().startsWith('👀');
  j.observarFeito ||= {};
  for (const end of (cfg?.observar?.carteiras || []).map((x) => String(x).match(/[1-9A-HJ-NP-Za-km-z]{32,44}/)?.[0]).filter(Boolean)) {
    if (j.observarFeito[end]) continue;
    if (await renomear(P, end, `👀 ${end.slice(0, 4)}`, log)) { j.observarFeito[end] = now; mudou = true; log(`observar: ${end.slice(0, 4)} entrou nas seguidas com 👀`); }
  }
  // 15/12 (Kerah): carteiras que ela manda para SEGUIR (config prova.adicionar) entram uma vez como 🧪 em prova.
  // A ⭐ continua vindo só pela cópia simulada (regra de 13/12)
  for (const end of (P.adicionar || []).map((x) => String(x).match(/[1-9A-HJ-NP-Za-km-z]{32,44}/)?.[0]).filter(Boolean)) {
    if (j.observarFeito[`prova:${end}`]) continue;
    if (await renomear(P, end, `${EMOJI} ${end.slice(0, 4)} (em prova)`, log)) { j.observarFeito[`prova:${end}`] = now; mudou = true; log(`prova: ${end.slice(0, 4)} entrou nas seguidas como 🧪 (pedido da Kerah)`); }
  }
  const emProva = (ap) => /^(🧪|⭐|💎)/u.test(String(ap || '').trim()) || obs(ap);
  // 1. Compras de carteira em prova: abre a cópia simulada (uma por carteira e moeda)
  // 22/12: comprou e já vendeu dentro da mesma volta (carteiras em prova são olhadas a cada 60 s): não abre, como a cópia de
  // verdade. Antes abria e a venda se perdia, então a cópia simulada só saía no stop e a carteira era reprovada à toa
  const jaSaiu = (c) => vendas.some((v) => v.carteira === c.carteira && v.mint === c.mint && v.at >= c.at);
  const abrir = novas.filter((c) => emProva(c.apelido) && !j.abertas[`${c.carteira}:${c.mint}`] && !jaSaiu(c));
  const vendeu = vendas.filter((v) => j.abertas[`${v.carteira}:${v.mint}`]);
  const precisa = [...new Set([...abrir.map((c) => c.mint), ...vendeu.map((v) => v.mint)])];
  let px = {};
  const leitura = now - (j.lida || 0) >= P.leituraSeg * 1000 && Object.keys(j.abertas).length;
  if (leitura) { j.lida = now; precisa.push(...Object.values(j.abertas).map((a) => a.mint)); }
  if (precisa.length) px = await precos([...new Set(precisa)]);
  const sol = abrir.length || vendeu.length ? await getSolUsd().catch(() => null) : null;
  for (const c of abrir) {
    const p = px[c.mint]; if (!p?.px || p.morta) continue; const ent = pxEntrada(p.px, precoPago(c, sol));
    const w = (j.carteiras[c.carteira] ||= { apelido: c.apelido, desde: now, ops: [] });
    w.apelido = c.apelido;
    j.abertas[`${c.carteira}:${c.mint}`] = { carteira: c.carteira, mint: c.mint, sym: p.sym, at: now, px: ent, pico: ent, v: MEDIDA, ...(c.barrada ? { barrada: 1 } : {}), atraso: Math.round((now - (c.at || now)) / 1000) };
    mudou = true;
  }
  const fechar = (k, a, saida, motivo) => {
    const g = (saida / a.px - 1) * 100;
    const w = (j.carteiras[a.carteira] ||= { apelido: '', desde: a.at, ops: [] });
    w.ops = [...(w.ops || []), { mint: a.mint, sym: a.sym, at: a.at, fim: now, pct: +g.toFixed(1), topo: +((a.pico / a.px - 1) * 100).toFixed(1), motivo, ...(a.v ? { v: a.v } : {}), ...(a.barrada ? { barrada: 1 } : {}) }].slice(-200);
    delete j.abertas[k]; mudou = true;
  };
  // 2. Ela vendeu: a cópia vende junto
  for (const v of vendeu) { const k = `${v.carteira}:${v.mint}`, a = j.abertas[k], p = px[v.mint]; if (a && p?.px) fechar(k, a, a.v ? pxSaida(p.px, precoPago(v, sol)) : p.px, 'ela vendeu'); }
  // 3. Stops e limite
  if (leitura) {
    for (const [k, a] of Object.entries(j.abertas)) {
      const p = px[a.mint]; if (!p?.px) { if (now - a.at > P.limiteMin * 60000 * 2) fechar(k, a, a.px * 0.5, 'sem preço (conta como -50%)'); continue; }
      if (p.morta) { fechar(k, a, 0, 'liquidez sumiu'); continue; }
      a.pico = Math.max(a.pico, p.px);
      const g = (p.px / a.px - 1) * 100;
      if (a.pico < a.px * (1 + P.trailAPartirPct / 100) && g <= -P.stopPct) fechar(k, a, p.px, `stop -${P.stopPct}%`);
      else if (a.pico >= a.px * (1 + P.trailAPartirPct / 100) && p.px <= a.pico * (1 - P.trailPct / 100)) fechar(k, a, p.px, `stop móvel ${P.trailPct}%`);
      else if (now - a.at >= P.limiteMin * 60000) fechar(k, a, p.px, `limite ${P.limiteMin} min`);
    }
  }
  // 4. Veredito: aprova (⭐) ou reprova
  for (const [end, w] of Object.entries(j.carteiras)) {
    const ops = valem(w.ops); if (!ops.length) { w.media = null; w.acerto = null; continue; }
    if (w.veredito) continue;
    const n = ops.length, media = ops.reduce((a, o) => a + o.pct, 0) / n, acerto = ops.filter((o) => o.pct > 0).length / n;
    w.media = +media.toFixed(1); w.acerto = +acerto.toFixed(2);
    if (obs(w.apelido)) continue; // 👀 só observa: sem veredito automático
    if (!P.promove) continue; // 23/12 (Kerah): ⭐ e 💎 agora vêm de scanner/diamante.mjs. Aqui fica só o registro das cópias
    if (n < P.minOperacoes || now - w.desde < P.minDias * 86400000) continue;
    const base = nomeBase(w.apelido) || end.slice(0, 4);
    if (media >= P.aprovaMediaPct && acerto >= P.aprovaAcerto) {
      if (await renomear(P, end, `⭐ ${base}`, log)) {
        w.veredito = 'aprovada'; w.vereditoAt = now; mudou = true;
        log(`PROVA: ${base} APROVADA (${n} cópias simuladas, média ${media.toFixed(1)}%, acerto ${Math.round(acerto * 100)}%): ganhou a ⭐`);
        if (P.avisar && avisar) await avisar({ titulo: `⭐ Carteira aprovada: ${base}`, texto: `A cópia simulada dela deu média de ${media >= 0 ? '+' : ''}${media.toFixed(1)}% em ${n} operações (acerto ${Math.round(acerto * 100)}%). Ganhou a ⭐: candidata a cópia. Nenhuma compra real foi feita.`, chave: `prova-${end}` }).catch(() => {});
      }
    } else if (media <= P.reprovaMediaPct) {
      if (await renomear(P, end, `${base} (reprovada)`, log)) {
        w.veredito = 'reprovada'; w.vereditoAt = now; mudou = true;
        log(`PROVA: ${base} reprovada (${n} cópias simuladas, média ${media.toFixed(1)}%)`);
      }
    }
  }
  j.at = now;
  if (mudou || leitura) await gravar(j);
}

export async function resumoProva() {
  const j = await ler();
  return {
    at: j.at || null, abertas: Object.keys(j.abertas || {}).length,
    carteiras: Object.entries(j.carteiras || {}).map(([end, w]) => ({ carteira: end, apelido: w.apelido, desde: w.desde, operacoes: valem(w.ops).length, antigas: (w.ops || []).length - valem(w.ops).length, media: w.media ?? null, acerto: w.acerto ?? null, veredito: w.veredito || 'em prova', ultimas: valem(w.ops).slice(-25) })),
  };
}
