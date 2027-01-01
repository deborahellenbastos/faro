// 01/01/2027 16:42 (Kerah: "pode ser então e faz 10 compras assim"): TESTE COM DINHEIRO DE VERDADE nas moedas do sir.computer. US$ 1 por moeda, 10 compras e para.
// Compra: 10 min de vida, US$ 5 mil ou mais, US$ 20 mil ou mais negociados nos últimos 5 min (a mesma conta da medição de sir.mjs, conferida uma vez só por moeda).
// Saída: metade em +300%, o resto em +500%. Sem stop. Vende antes se tirarem 30% da liquidez ou se o contrato puder criar ou congelar moedas.
// 17:34 (Kerah, PUMP: +76% e depois -90% com a MiaoMiao entre os donos desde o começo): carteira de despejo (fora a ECHO sozinha) ou dev que já deu golpe entre os donos = não compra; apareceu depois da compra = vende tudo na hora.
// A moeda entra em "Só manual" com a marca "onda": a vigia não vende, quem cuida é este arquivo. Se a Kerah mudar o modo dela no painel, este arquivo solta a moeda.
// Quem liga é a Kerah, no botão "Onda" do painel (começa desligado). Com a Onda ou a "Compra auto" desligada não compra; as abertas continuam sendo vendidas nas metas. Desligar tudo: "onda": { "ligado": false } no config.json
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'; import { fileURLToPath } from 'node:url'; import path from 'node:path';
import { liquidezTirada } from './trail-vivo.mjs'; import { lerSegurar, definirSegurar, MANUAL } from './manual.mjs';
export const O = { ligado: true, usd: 1, max: 10, de: 10, ate: 13, mcapMin: 5000, vol5: 20000, metade: 300, tudo: 500, tetoPct: 25, liqPct: 30, reservaSol: 0.02, taxaCompra: 500000, taxaVenda: 1000000 };
const MIN = 60000, EU = fileURLToPath(import.meta.url), DIR = () => process.env.FARO_PUSH_DIR || '/var/lib/faro', EST = () => process.env.FARO_ESTADO || DIR(); export const ARQ = () => path.join(DIR(), 'onda.json');
const ler = (a, v) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return v; } }, gravar = (a, j) => { mkdirSync(path.dirname(a), { recursive: true }); const t = `${a}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(j)); renameSync(t, a); };
export const feitas = (E) => (E.compras || []).filter((c) => c.ok), abertas = (E) => feitas(E).filter((c) => !c.fim && !c.solta);
const BOTAO = () => path.join(DIR(), 'onda-ligada.json'), SAIDA = () => process.env.FARO_ONDA || path.join(path.dirname(EU), '..', 'docs', 'onda.json');
export const ondaLigada = () => ler(BOTAO(), {}).on === true;
export function salvarOnda(on) { if (typeof on !== 'boolean') throw new Error('Escolha entre ligar e desligar'); gravar(BOTAO(), { on, at: Date.now() }); return { on }; }
export const mintsOnda = () => abertas(ler(ARQ(), {})).map((c) => c.mint);
const mil = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1).replace('.', ',')} mi` : `${Math.round(v / 1000)} mil`);
// Mesma conta da medição: só velas de 1 min já fechadas. v = [ms, abre, máx, mín, fecha, volume US$]
export function avaliar(v, px, now, c = O) {
  const t = Math.floor(now / MIN) * MIN, F = (v || []).filter((x) => x[0] + MIN <= t), u = F[F.length - 1]; if (!u || t - u[0] > 4 * MIN) return { espera: 'sem gráfico recente' }; if (!(px > 0)) return { espera: 'sem preço' };
  const v5 = Math.round(F.reduce((s, x) => s + (x[0] + MIN > t - 5 * MIN ? x[5] : 0), 0)), mc = Math.round(Math.min(px, u[4]) * 1e9);
  return { mc, v5, ok: mc >= c.mcapMin && v5 >= c.vol5, por: mc < c.mcapMin ? `vale US$ ${mc}` : v5 < c.vol5 ? `só US$ ${v5} em 5 min` : null };
}
export const ganho = (c, px) => (c.ent > 0 && px > 0 ? (px / c.ent - 1) * 100 : null);
export async function procurar(E, d, c = O, now = Date.now()) {
  E.compras ||= []; E.vistas ||= {}; for (const [m, x] of Object.entries(E.vistas)) if (now - x.at > 3 * 86400000) delete E.vistas[m]; if (feitas(E).length >= c.max) return 0;
  const L = (await d.lista()).filter((x) => now - x.at >= c.de * MIN && now - x.at < c.ate * MIN && !E.vistas[x.m] && !E.compras.some((y) => y.mint === x.m)); let n = 0;
  for (const x of L) { if (feitas(E).length >= c.max) break;
    const j = await d.moeda(x.m).catch(() => null), v = j ? await d.velas(x.m).catch(() => null) : null; if (!j || !v) continue; const a = avaliar(v, j.px, now, c); if (a.espera) continue;
    const nao = (por) => { E.vistas[x.m] = { at: now, s: x.s, mc: a.mc, v5: a.v5, por }; d.log(`${x.s}: não comprei (${por})`); }; if (!a.ok) { nao(a.por); continue; }
    if (!d.onda()) return n; if (!d.ligada()) { nao('Compra auto desligada'); continue; } if (j.cria || j.congela) { nao('o contrato deixa criar ou congelar moedas'); continue; } const g = (await d.grupo()).get(x.m); if (g) { nao(`comprada pelo ${g}`); continue; }
    const H = await d.carteira().catch(() => null), solUsd = await d.solUsd().catch(() => 0), saldo = await d.saldo().catch(() => null); if (!H || !(solUsd > 0) || saldo == null) continue; // tenta de novo na próxima volta, até 13 min de vida
    const gp = await d.golpe(x.m).catch(() => undefined); if (gp === undefined) { if (now - x.at < (c.ate - 1) * MIN) continue; nao('não consegui ler os donos'); continue; } if (gp) { nao(gp); continue; } // sem ler os donos não compra
    const tem = H.find((h) => h.mint === x.m)?.amount || 0; if (tem * j.px > 0.25) { nao('você já tem esta moeda'); continue; } const sol = +(c.usd / solUsd).toFixed(5); if (saldo - sol - 0.004 < c.reservaSol) { nao('SOL livre não chega'); continue; }
    const r = { mint: x.m, symbol: x.s, at: now, usd: c.usd, sol, px: j.px, mcap: a.mc, v5: a.v5, inf: x.inf, ok: false, antes: tem, indo: true }; E.compras.push(r); d.salvar(E); await d.segurar(x.m, MANUAL); // gravada ANTES de comprar: se o robô cair no meio, não compra duas vezes
    try { const b = await d.comprar(x.m, sol, { sol: j.px * (1 + c.tetoPct / 100) / solUsd, dec: j.dec }); r.ok = true; r.sig = b.sig; r.tokens = Number(b.outAmount) / 10 ** j.dec; r.ent = sol * solUsd / r.tokens; } catch (e) { if (/sem confirmação|expirou|timeout|network|fetch/i.test(e.message)) { r.ok = true; r.duvida = e.message; r.tokens = c.usd / j.px; r.ent = j.px; } else r.erro = e.message; }
    delete r.indo; n++; if (!r.ok) { await d.segurar(x.m, null); E.vistas[x.m] = { at: now, s: x.s, mc: a.mc, v5: a.v5, por: `compra falhou: ${r.erro}` }; d.log(`${x.s}: compra falhou: ${r.erro}`); d.salvar(E); continue; }
    d.salvar(E); const k = feitas(E).length; d.log(`COMPROU ${x.s} por US$ ${c.usd} (${k} de ${c.max}): vale US$ ${a.mc}, US$ ${a.v5} em 5 min, ${x.inf} carteiras receberam${r.duvida ? ` SEM CONFIRMAÇÃO: ${r.duvida}` : ''}`);
    await d.avisar({ titulo: `🌊 Onda comprou ${x.s} (${k} de ${c.max})`, texto: `US$ ${c.usd} com ${Math.floor((now - x.at) / MIN)} min de vida. Vale US$ ${mil(a.mc)}, com US$ ${mil(a.v5)} negociados em 5 min. Metade sai em +${c.metade}%, o resto em +${c.tudo}%. Sem stop.`, mint: x.m, chave: `onda-compra-${x.m}` });
  }
  return n;
}
// quanto da carteira vender: só a parte que este teste comprou (centavos recebidos ou compra dela da mesma moeda ficam de fora)
export const fatia = (c, tem, metade) => { const q = metade ? c.tokens * 0.5 : c.tokens * (c.metade ? 0.5 : 1); if (!(tem > 0)) return 0; const f = q / tem; return f >= 0.97 ? 1 : f; };
async function vender(E, d, r, metade, por, now) {
  if (now < (r.tentar || 0)) return false; r.tentar = now + 5000; const H = await d.carteira(), tem = H.find((h) => h.mint === r.mint)?.amount || 0, f = fatia(r, tem, metade); if (!(f > 0)) return false; if (metade && tem < r.tokens * 0.6) { r.metade = now; d.salvar(E); d.log(`${r.symbol}: metade já tinha saído`); return true; }
  let s; try { s = await d.vender(r.mint, f); } catch (e) { const T = (await d.carteira().catch(() => null))?.find((h) => h.mint === r.mint)?.amount ?? tem; if (T < tem * (1 - f * 0.9)) s = { outSol: null, duvida: e.message }; else { r.falhas = (r.falhas || 0) + 1; if (r.falhas <= 3 || r.falhas % 20 === 0) d.log(`${r.symbol}: venda falhou (${r.falhas}x): ${e.message}`); if (r.falhas === 5) await d.avisar({ titulo: `Venda difícil: ${r.symbol}`, texto: `O robô está tentando vender (${por}) e não conseguiu 5 vezes. Segue tentando.`, mint: r.mint, chave: `onda-dificil-${r.mint}`, urgente: true }); d.salvar(E); return false; } }
  if (s.nada) return false; delete r.falhas; const sol = s.outSol ?? null; r.saiu = +((r.saiu || 0) + (sol || 0)).toFixed(6); if (metade) r.metade = now; else { r.fim = now; r.por = por; r.r = +((r.saiu / r.sol - 1) * 100).toFixed(0); }
  d.salvar(E); d.log(`VENDEU ${metade ? 'metade' : 'tudo'} de ${r.symbol}: ${por}${sol != null ? `, ${sol.toFixed(4)} SOL` : ''}${r.fim ? `. Resultado ${r.r >= 0 ? '+' : ''}${r.r}%` : ''}`);
  await d.avisar({ titulo: `🌊 Onda vendeu ${metade ? 'metade' : 'tudo'} de ${r.symbol}`, texto: `${por}.${r.fim ? ` Resultado final: ${r.r >= 0 ? '+' : ''}${r.r}% em US$ ${r.usd}.` : ` O resto segue até +${O.tudo}%.`}`, mint: r.mint, chave: `onda-venda-${r.mint}-${metade ? 1 : 2}` }); return true;
}
export async function cuidar(E, d, c = O, now = Date.now()) {
  const A = abertas(E); if (!A.length) return 0; const esc = await d.escolhas(); for (const r of A) { const e = esc[r.mint]; if (e && e.origem !== 'onda') { r.solta = now; d.log(`${r.symbol}: você mudou o modo no painel, o teste solta a moeda`); d.salvar(E); } }
  if (now - (E.cartAt || 0) > 20000) { const H = await d.carteira().catch(() => null); if (H) { E.cartAt = now; for (const r of abertas(E)) { const t = H.find((h) => h.mint === r.mint)?.amount || 0; if (t >= r.tokens * (r.metade ? 0.5 : 1) * 0.05) { r.sumiu = 0; if (!r.lida && !r.metade) { const q = t - (r.antes || 0); if (r.duvida || (q > r.tokens * 0.8 && q < r.tokens * 1.25)) { r.ent = r.ent * r.tokens / q; r.tokens = q; } r.lida = 1; delete r.duvida; } continue; } if (now - r.at < 90000 || (r.sumiu = (r.sumiu || 0) + 1) < 3) continue; await d.segurar(r.mint, null); if (r.duvida) { r.ok = false; r.erro = 'a compra não apareceu na carteira'; } else { r.fim = now; r.por = 'vendida por você'; } d.log(`${r.symbol}: ${r.erro || r.por}`); d.salvar(E); } } }
  const B = abertas(E).filter((r) => !r.duvida); if (!B.length) return 0; const J = await d.moedas(B.map((r) => r.mint)).catch(() => ({})); let n = 0;
  if (now - (E.liqAt || 0) > 12000) { E.liqAt = now; const P = await d.pares(B.map((r) => r.mint)).catch(() => ({})); for (const r of B) { const p = P[r.mint]; if (!p?.liq) continue; const h = ((d.hist ||= {})[r.mint] = (d.hist[r.mint] || []).filter((x) => now - x[0] <= 5 * MIN)); h.push([now, p.liq, p.px, p.par]); const q = liquidezTirada(h); r.liq = q >= c.liqPct ? (r.liq || 0) + 1 : 0; r.liqQ = Math.round(q); } }
  // donos: uma moeda por vez, a mais atrasada; a cada 20 s na 1ª hora, depois a cada 2 min. Visto uma vez, vale até vender
  { const r = B.filter((x) => !x.despejo && now - (x.donosAt || 0) >= (now - x.at < 3600000 ? 20000 : 120000)).sort((a, b) => (a.donosAt || 0) - (b.donosAt || 0))[0]; if (r) { r.donosAt = now; const p = d.golpe(r.mint).then((gp) => { r.donosOk = now; if (gp && !/^Dev /.test(gp)) { r.despejo = gp; d.log(`${r.symbol}: ${gp}. Vendendo tudo`); d.salvar(E); } }, () => {}); if (d.esperaDonos) await p; } }
  for (const r of B) { const j = J[r.mint], g = ganho(r, j?.px); if (g != null) { r.agora = Math.round(g); r.pico = Math.max(r.pico || 0, r.agora); r.fundo = Math.min(r.fundo ?? 0, r.agora); if (!r.seis && now - r.at > 6 * 3600000) r.seis = r.agora; }
    if (r.despejo) { if (await vender(E, d, r, false, r.despejo, now)) n++; continue; }
    r.ruim = j && (j.cria || j.congela) ? (r.ruim || 0) + 1 : 0; if (r.liq >= 2) { if (await vender(E, d, r, false, `tiraram ${r.liqQ}% da liquidez`, now)) { n++; continue; } } if (r.ruim >= 3) { if (await vender(E, d, r, false, 'golpe no contrato: agora deixa criar ou congelar moedas', now)) { n++; continue; } }
    const alvo = g >= c.tudo ? c.tudo : g >= c.metade && !r.metade ? c.metade : 0; if (!alvo) { r.bateu = 0; continue; } if ((r.bateu = (r.bateu || 0) + 1) < 2) continue; // duas leituras seguidas e a cotação de venda de verdade
    const q = await d.cotar(r.mint).catch(() => null), gq = q > 0 ? ganho(r, q) : null; if (gq == null || gq < alvo * 0.93) { if (now - (r.disse || 0) > MIN) { r.disse = now; d.log(`${r.symbol}: preço em +${Math.round(g)}%, mas a venda pagaria ${gq == null ? 'sem cotação' : `+${Math.round(gq)}%`}; esperando`); } continue; }
    if (await vender(E, d, r, alvo === c.metade, `bateu +${alvo}% (estava +${Math.round(gq)}%)`, now)) n++; }
  return n;
}
export function resumo(E) { const F = feitas(E), val = (r) => (r.fim ? r.saiu || 0 : (r.saiu || 0) + r.sol * (r.metade ? 0.5 : 1) * (1 + (r.agora ?? 0) / 100)), pos = F.reduce((s, r) => s + r.sol, 0), vale = F.reduce((s, r) => s + val(r), 0); return { n: F.length, abertas: abertas(E).length, metade: F.filter((r) => r.metade).length, pct: pos > 0 ? Math.round((vale / pos - 1) * 100) : 0, usd: +(F.reduce((s, r) => s + r.usd, 0) * (pos > 0 ? vale / pos : 1)).toFixed(2) }; }
export async function fechar(E, d, c = O, now = Date.now()) {
  const F = feitas(E); if (F.length < c.max) return false; const R = resumo(E), lista = F.map((r) => `${r.symbol} ${r.fim && r.r != null ? `${r.r >= 0 ? '+' : ''}${r.r}%` : `${(r.agora ?? 0) >= 0 ? '+' : ''}${r.agora ?? 0}%`}`).join(', ');
  if (!E.cheio) { E.cheio = now; d.salvar(E); d.log(`${c.max} compras feitas, não compra mais`); await d.avisar({ titulo: `🌊 Onda: ${c.max} compras feitas`, texto: `O teste não compra mais. As abertas seguem até +${c.metade}% e +${c.tudo}%.`, chave: 'onda-cheia' }); }
  if (!E.contou && (!abertas(E).length || now - Math.max(...F.map((r) => r.at)) > 6 * 3600000)) { E.contou = now; d.salvar(E); d.log(`RESULTADO: US$ ${F.length * c.usd} viraram US$ ${R.usd} (${R.pct >= 0 ? '+' : ''}${R.pct}%). ${lista}`); await d.avisar({ titulo: `🌊 Onda: US$ ${F.length * c.usd} viraram US$ ${String(R.usd).replace('.', ',')}`, texto: lista, chave: 'onda-resultado' }); return true; } return false;
}
// o que o painel lê (docs/onda.json, fora do git)
export const paraPainel = (E, c, on, compraAuto, now = Date.now()) => { const R = resumo(E); return { at: now, on, compraAuto, max: c.max, usd: c.usd, n: R.n, abertas: R.abertas, metade: R.metade, pct: R.pct, vale: R.usd, compras: feitas(E).map((r) => ({ s: r.symbol, m: r.mint, at: r.at, r: r.fim ? r.r ?? null : r.agora ?? null, fim: !!r.fim, metade: !!r.metade })) }; };
// ---------- de verdade, no servidor ----------
async function ligacoes(log) {
  const raiz = path.resolve(path.dirname(EU), '..'), cfg = JSON.parse(readFileSync(path.join(raiz, 'config.json'), 'utf8')), A = await import('./api.mjs'), { summarizeRug, golpeCheck, soEcho } = await import('./analyze.mjs'), { lerGolpistas } = await import('./manual.mjs'), { createTrader } = await import('./trader.mjs'), { avisar } = await import('./push.mjs'), { moedasDoGrupo } = await import('./jeito.mjs'), w = (process.env.FARO_WALLET || '').trim(); cfg.carteira = { ...(cfg.carteira || {}), enderecoPublico: w };
  A.rugGuardar(10000); const T = await createTrader(cfg, log); if (!T?.comprar) throw new Error('compra automática desligada no servidor ou sem a chave do robô'); const json = async (u, ms = 5000) => { const r = await fetch(u, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(`${new URL(u).host} ${r.status}`); return r.json(); };
  const limpa = (x) => ({ px: Number(x.usdPrice) || 0, dec: Number.isFinite(x.decimals) ? x.decimals : 6, cria: x.audit?.mintAuthorityDisabled === false, congela: x.audit?.freezeAuthorityDisabled === false }), moedas = async (L) => Object.fromEntries(((await json(`https://datapi.jup.ag/v1/assets/search?query=${L.slice(0, 50).join(',')}`, 4000)) || []).filter((x) => L.includes(x.id)).map((x) => [x.id, limpa(x)]));
  return { log, avisar: (x) => avisar(x).catch(() => 0), salvar: (E) => gravar(ARQ(), E), moedas, moeda: async (m) => (await moedas([m]))[m] || null,
    lista: async () => { const j = ler(path.join(EST(), 'sir-lista.json'), {}); return Date.now() - (j.at || 0) < 4 * MIN ? j.L || [] : []; }, ligada: () => ler(path.join(DIR(), 'compra-auto.json'), {}).on === true, onda: ondaLigada, escolhas: lerSegurar,
    segurar: async (m, a) => { if (a == null) { if ((await lerSegurar())[m]?.origem === 'onda') await definirSegurar(m, null); } else await definirSegurar(m, a, { origem: 'onda' }); },
    grupo: async () => moedasDoGrupo(ler(path.join(raiz, 'config.json'), {}).vigias?.grupos, ler(path.join(EST(), 'vigias.json'), {}), ler(path.join(DIR(), 'ao-vivo.json'), {})),
    golpe: async (m) => { let s = await A.getRugReport(m).then(summarizeRug).catch(() => null); if (!s || s.vazio || !s.holders?.length) s = summarizeRug(await A.relatorioDonos(m)); if (!s?.holders?.length) throw new Error('sem os donos'); const g = golpeCheck(s, await lerGolpistas(), m); return g && !soEcho(g) ? g : null; }, // null = limpa
    carteira: () => A.getWalletHoldings(w), solUsd: () => A.getSolUsd(), saldo: () => T.saldoSol(),
    velas: async (m) => ((await json(`https://datapi.jup.ag/v2/charts/${m}?interval=1_MINUTE&to=${Date.now()}&candles=30&type=price&quote=usd`))?.candles || []).map((k) => [k.time * 1000, +k.open, +k.high, +k.low, +k.close, +k.volume || 0]).sort((a, b) => a[0] - b[0]),
    pares: async (L) => { const o = {}; for (const p of (await json(`https://api.dexscreener.com/tokens/v1/solana/${L.slice(0, 30).join(',')}`)) || []) { const m = p.baseToken?.address, liq = Number(p.liquidity?.usd) || 0; if (m && liq > (o[m]?.liq || 0)) o[m] = { liq, px: Number(p.priceUsd) || 0, par: p.pairAddress }; } return o; },
    cotar: async (m) => { const [q, s] = await Promise.all([T.cotarVenda(m), A.getSolUsd()]); return q?.solPorMoeda > 0 && s > 0 ? q.solPorMoeda * s : null; },
    comprar: async (m, sol, teto) => { cfg.compra.solPorCompra = sol; return T.comprar(m, teto, { taxaMax: O.taxaCompra }); }, vender: (m, f) => T.sellAll(m, f, { urgente: true, taxaMax: O.taxaVenda }) };
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [onda] ${s}`), cfg = () => ({ ...O, ...(ler(path.join(path.dirname(EU), '..', 'config.json'), {}).onda || {}) }); let sair = false, d = null, t1 = 0, disse = 0; process.on('SIGTERM', () => { sair = true; });
  { const velho = Number(process.argv[3]) || 0, lim = Date.now() + 90000, vive = () => { try { process.kill(velho, 0); return true; } catch { return false; } }; while (velho > 0 && vive() && !sair) { if (Date.now() > lim) { try { process.kill(velho, 'SIGKILL'); } catch { /* já saiu */ } } await new Promise((r) => setTimeout(r, 200)); } } // nunca dois ao mesmo tempo: só lê o estado depois que o antigo saiu
  const E = ler(ARQ(), {}), ate = Date.now() + 4 * 3600000;
  for (const r of E.compras || []) if (r.indo) { delete r.indo; r.ok = true; r.duvida = 'o robô reiniciou no meio da compra'; r.tokens = r.usd / r.px; r.ent = r.px; }
  while (!sair && Date.now() < ate) { const t = Date.now(); try { const c = cfg(); if (c.ligado === false && !abertas(E).length) break; d ||= await ligacoes(log); await cuidar(E, d, c, Date.now()); if (Date.now() - t1 > 10000) { t1 = Date.now(); if (c.ligado !== false && d.onda()) await procurar(E, d, c, Date.now()); await fechar(E, d, c, Date.now()); d.salvar(E); try { gravar(SAIDA(), paraPainel(E, c, d.onda(), d.ligada())); } catch { /* painel sem o arquivo */ } }
      if (Date.now() - disse > 10 * MIN) { disse = Date.now(); const R = resumo(E), L = await d.lista(); log(`de pé: ${R.n} de ${c.max} compras, ${R.abertas} abertas${R.n ? ` (${R.pct >= 0 ? '+' : ''}${R.pct}%)` : ''}; ${L.length} lançamentos novos na lista${d.onda() ? '' : '; Onda desligada no painel'}${d.ligada() ? '' : '; Compra auto desligada'}`); } } catch (e) { log(`erro: ${e.message}`); await new Promise((r) => setTimeout(r, d ? 5000 : 60000)); }
    await new Promise((r) => setTimeout(r, Math.max(500, (abertas(E).length ? 3000 : 10000) - (Date.now() - t)))); }
  process.exit(0);
}
