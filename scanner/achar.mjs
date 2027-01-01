// 23/12 (pedido da Kerah): "Achar carteiras desta moeda". Ela cola o link no painel e o Faro:
//  1. baixa o Top 100 de quem lucrou na moeda (Dexploit)  2. tira dev, robô e quem não dá para copiar
//  3. procura quem se repete entre as vencedoras das outras moedas guardadas (scanner/vencedoras.mjs)
//  4. lê o histórico de 14 dias das melhores  5. dá o veredito com o motivo
// Só leitura: não segue ninguém e não compra nada. O pedido chega por analisar-manual.json (scanner/manual.mjs), o laço ao
// vivo chama vigiarAchar a cada 15 s, a análise roda num processo à parte e o resultado vai para docs/achar.json (fora do git)
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, openSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { lerPedidosAchar } from './manual.mjs';
import { chave, guardarTop100 } from './dexploit-diario.mjs';
import { historicoCarteira } from './carteira-historico.mjs';
import { funil, lembrarVencedoras } from './vencedoras.mjs';
import { getSolUsd } from './api.mjs';
import { C, avaliar, precosDe, soTiro } from './criterio.mjs';
import { avaliarPassado, medirEntradas, velasDaCompra } from './passado.mjs';

const API = 'https://api.dexploit.dev', EU = fileURLToPath(import.meta.url);
// 23/12 (Kerah: "pode aumentar? às vezes me empolgo"): eram 10 moedas por dia. Quem segura agora é a cota do mês (10.000
// chamadas): fica reservado o que a análise diária gasta até o fim do mês e o resto é livre. 40 por dia é só trava de segurança
export const MAX_HIST = 12, MOEDAS_DIA = 40, SALDO_MIN = 150, GUARDA = 40, CUSTO_MOEDA = 2 + 45 * 3, COMPLETAS = 5, REGRA = 4, GASTO_DIARIO = 200;
export function restam(saldo, agora = Date.now()) {
  if (saldo == null) return null;
  const d = new Date(agora - 3 * 3600000), dias = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate() - d.getUTCDate();
  return Math.max(0, Math.floor((saldo - SALDO_MIN - GASTO_DIARIO * dias) / CUSTO_MOEDA));
}
const HIST_VALE = 7 * 86400000, REFAZER = 3600000, TENTATIVAS = 2;
const dirEst = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro';
const saida = () => process.env.FARO_ACHAR || path.join(path.dirname(EU), '..', 'docs', 'achar.json');
const marca = () => path.join(dirEst(), 'achar.rodando');
const diaBr = (t) => new Date(t - 3 * 3600000).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ler = (a, vazio) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return vazio; } };
export const lerAchar = () => ler(saida(), { at: 0, moedas: [] });
function gravar(j) { j.at = Date.now(); mkdirSync(path.dirname(saida()), { recursive: true }); const tmp = `${saida()}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(j)); renameSync(tmp, saida()); }

// Falta analisar: pedido sem resposta, resposta que parou no meio, ou pedido novo de uma moeda vista há mais de 1 h
export function pendentes(pedidos, j) {
  return Object.entries(pedidos).filter(([ad, p]) => {
    const x = j.moedas.find((m) => m.pedido === ad); if (!x) return true;
    if (x.status === 'rodando') return (x.tentativas || 1) < TENTATIVAS;
    if (x.remedir) return true; // 23/12: "Vale testar" dado pela regra antiga
    // bateu no limite do dia: volta sozinha quando o limite muda ou no dia seguinte
    if (x.status === 'erro' && /^limite de \d+ /.test(x.erro || '')) return p.at > x.pedidoAt || !x.erro.startsWith(`limite de ${MOEDAS_DIA} `) || diaBr(x.at) !== diaBr(Date.now());
    return p.at > x.pedidoAt && (x.status === 'erro' || p.at - x.prontoAt > REFAZER);
  }).sort((a, b) => a[1].at - b[1].at);
}
function vivo() { try { const pid = Number(readFileSync(marca(), 'utf8')); if (!(pid > 0)) return false; process.kill(pid, 0); return true; } catch { return false; } }
export async function vigiarAchar({ log = console.log } = {}) {
  if (!vivo()) { const j = lerAchar(); if (regraNova(j)) gravar(j); }
  const ped = await lerPedidosAchar(); if (vivo() || (!pendentes(ped, lerAchar()).length && !paraCompletar(lerAchar()).length)) return false;
  let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
  spawn(process.execPath, [EU, 'rodar'], { detached: true, stdio: ['ignore', fd, fd], env: process.env }).unref();
  log('Achar carteiras: análise começou num processo à parte');
  return true;
}

// Quem vai para o histórico primeiro: quem se repete em mais moedas, depois quem lucrou mais nesta
export function ordenar(boas, B, mint) {
  return boas.map((t) => ({ ...t, onde: Object.entries(B.c[t.carteira] || {}).filter(([m]) => m !== mint).map(([m, v]) => ({ nome: B.moedas[m]?.nome || m.slice(0, 4), pos: v[0], lucroSol: v[1] })) }))
    .sort((a, b) => b.onde.length - a.onde.length || b.lucroSol - a.lucroSol);
}
// 23/12: quem decide são os critérios da Kerah (scanner/criterio.mjs)
export function vereditoAchar(h) {
  const { nao, obs } = avaliar(h?.crit, { lixo: h?.lixo });
  // 24/12: "Vale testar" agora também pede que copiar as moedas que ela já comprou tivesse dado lucro (scanner/passado.mjs)
  if (h?.crit && !nao.length) { const p = avaliarPassado(h.passado); nao.push(...p.nao); obs.push(...p.obs); }
  if (nao.length) return { v: 'nao', motivos: nao };
  return obs.length ? { v: 'obs', motivos: obs } : { v: 'sim', motivos: ['passou em todos os seus critérios', 'para o 💎 falta conferir a cópia ao vivo'] };
}
// 28/12: em rodada grande a fonte de gráficos pede pausa de 1 min. Espera e tenta de novo, senão a carteira seria julgada com gráfico faltando
export const comPaciencia = (f, espera = 62000) => async (...a) => { for (let i = 0; ; i++) { try { return await f(...a); } catch (e) { if (!e?.rateLimited || i >= 2) throw e; await new Promise((r) => setTimeout(r, espera)); } } };
// Lê o histórico e, só em quem passou no resto, abre os gráficos (até 30, grátis): quanto lixo ela compra e quanto daria copiar
export async function lerCarteira(dx, w, { agora, solUsd, lixoDe, passo, comCopias, cedo }) {
  const L = await historicoCarteira(dx, w, { d14: agora - 14 * 86400000, dia: diaBr(agora), paginas: 3, solUsd, cedo });
  const h = { at: agora, regra: REGRA, lucroUsd: L.lucroUsd, vendas: L.vendas, holdMin: L.crit?.holdMin ?? L.holdMin, crit: L.crit || null, lixo: lixoDe(w) }, ent = L.crit?.entradas || [];
  const nao = h.crit ? avaliar(h.crit, { lixo: h.lixo }).nao : null;
  if (nao && (!nao.length || soTiro(nao))) {
    passo?.(); const p = await precosDe(ent.map((e) => e[0]), solUsd || 1).catch(() => null), m = await medirEntradas(ent, comPaciencia(velasDaCompra(p || {}, agora)), agora, p); h.passado = m.passado; h.dobra = m.dobra; if (comCopias) h.copias = m.copias; if (!(h.lixo?.n >= C.lixoMinN)) h.lixo = m.lixo;
  }
  if (h.crit) { h.moedas = ent.map((e) => e[0]); delete h.crit.entradas; }
  return h;
}
// Moedas vistas antes da regra nova: o que era "Vale testar" é medido de novo, "Observar" ganha o motivo certo
export function regraNova(j) {
  let n = 0;
  for (const m of j.moedas) { if (m.status !== 'pronto' || m.regra === REGRA) continue; const da3 = m.regra === 3; m.regra = REGRA; n++;
    if (da3) { for (const l of m.linhas || []) if (l.veredito.v === 'sim') { m.remedir = true; l.veredito = { v: 'obs', motivos: ['falta simular a cópia nas moedas que ela já comprou'], refazer: true }; } continue; } // os critérios são os mesmos
    for (const l of m.linhas || []) { if (l.veredito.v === 'nao') continue; if (l.veredito.v === 'sim') m.remedir = true; l.veredito = { v: 'obs', motivos: ['falta medir com os seus critérios'], refazer: l.veredito.v === 'sim' || undefined }; } }
  return n;
}

// Link do DexScreener traz o endereço do par; link da pump.fun ou endereço solto traz a moeda
export async function resolver(ad) {
  const pega = async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(10000) }); return r.ok ? await r.json() : null; } catch { return null; } };
  const a = await pega(`https://api.dexscreener.com/latest/dex/pairs/solana/${ad}`), p = a?.pairs?.[0] || a?.pair || (await pega(`https://api.dexscreener.com/tokens/v1/solana/${ad}`))?.[0];
  return { mint: p?.baseToken?.address || ad, sym: p?.baseToken?.symbol || ad.slice(0, 4), mcap: Math.round(p?.marketCap || p?.fdv || 0) || null };
}

export const clienteDx = (KEY, pausa = 250, conta = () => {}) => async (rota) => { for (let i = 0; ; i++) {
  conta(); const r = await fetch(API + rota, { headers: { 'X-API-Key': KEY }, signal: AbortSignal.timeout(20000) });
  if (r.status === 429 && i < 1) { await sleep(2000); continue; }
  if (!r.ok) throw new Error(`Dexploit respondeu ${r.status}`); await sleep(pausa); return r.json(); } };
export const lixoEm = (selet, w) => { const v = Object.values(selet[w] || {}); return v.length ? { n: v.length, de: v.length, pct: Math.round(v.filter((y) => y[1] !== 'ok').length / v.length * 100) } : null; };
const ordemLinhas = (L) => { const O = { sim: 0, obs: 1, nao: 2 }; L.sort((a, b) => O[a.veredito.v] - O[b.veredito.v] || !!b.hist - !!a.hist || b.onde.length - a.onde.length); };

// 31/12 22:42 (Kerah: "não foi visto histórico nem meus critérios e precisamos disso"): a 1ª passada lê as 12 melhores e mostra logo. Depois esta lê TODAS as que
// dão para copiar, nas 5 moedas mais recentes, uma por uma. Grava a cada carteira: se parar no meio ou chegar pedido novo, continua de onde estava
export const paraCompletar = (j, agora = Date.now()) => (j.moedas || []).slice(0, COMPLETAS).filter((m) => m.status === 'pronto' && m.regra === REGRA && m.mint && !m.remedir && !m.completa && !(m.adiado > agora)).map((m) => m.pedido);
export async function completarMoeda(ad, { log = console.log, pausa = 250, parar = async () => false } = {}) {
  const j = lerAchar(), x = j.moedas.find((m) => m.pedido === ad), agora = Date.now(), KEY = chave(); if (!x) return null; let gastou = 0, falhas = 0, lidas = 0;
  const dx = clienteDx(KEY, pausa, () => { gastou++; }), adiar = (h, aviso) => { x.adiado = agora + h * 3600000; x.aviso = aviso; delete x.lendo; gravar(j); log(`Achar carteiras: ${x.sym} parou em ${lidas} (${aviso})`); return x; };
  try {
    if (!KEY) return adiar(6, 'Falta a chave do Dexploit no servidor.');
    const c = await dx('/credits'), fim = new Date(agora - 3 * 3600000), dias = new Date(Date.UTC(fim.getUTCFullYear(), fim.getUTCMonth() + 1, 0)).getUTCDate() - fim.getUTCDate(), livre = (c.monthly_remaining ?? 1e6) - SALDO_MIN - GASTO_DIARIO * dias; j.restam = restam(c.monthly_remaining, agora) ?? j.restam;
    let tr = ler(path.join(dirEst(), 'top100.json'), {})[x.mint]?.traders; if (!tr?.length) { tr = (await dx(`/v2/pnl/tokens/${x.mint}/traders?limit=100`)).traders || []; if (!tr.length) return adiar(24, 'O Dexploit não devolveu o Top 100 desta moeda agora.'); guardarTop100(x.mint, x.sym, tr, 'Achar carteiras'); }
    const { f, boas } = funil(tr), fila = ordenar(boas, lembrarVencedoras(dirEst(), [], agora), x.mint), selet = ler(path.join(dirEst(), 'seletividade.json'), {}).c || {}, solUsd = await getSolUsd().catch(() => null); x.f = f;
    const H = {}; for (const m of j.moedas) for (const l of m.linhas || []) if (l.hist?.regra === REGRA && agora - l.hist.at < HIST_VALE) H[l.carteira] = l.hist;
    const feita = new Set(x.linhas.filter((l) => l.hist?.regra === REGRA).map((l) => l.carteira)), falta = fila.filter((t) => !feita.has(t.carteira)); for (const l of x.linhas) if (!l.hist) l.veredito = { v: 'obs', motivos: ['na fila: vou ler o histórico dela'] };
    for (const t of falta) {
      if (await parar()) { delete x.lendo; gravar(j); return x; } x.lendo = { n: feita.size + lidas + 1, de: feita.size + falta.length }; gravar(j);
      let h = H[t.carteira] || null;
      if (!h) { if (gastou + 4 > livre) return adiar(6, 'A cota do Dexploit deste mês acabou no meio. Continuo sozinho quando ela renovar.');
        try { h = await lerCarteira(dx, t.carteira, { agora, solUsd, cedo: true, lixoDe: (w) => lixoEm(selet, w) }); falhas = 0; } catch (e) { log(`Achar carteiras: ${t.carteira.slice(0, 4)}: ${e.message}`); if (++falhas >= 3) return adiar(1, 'O Dexploit parou de responder. Tento de novo em 1 hora.'); } }
      lidas++; const l = { ...t, tags: t.tags.filter((y) => y === 'sniper'), hist: h, veredito: h ? vereditoAchar(h) : { v: 'obs', motivos: ['o Dexploit não respondeu sobre ela'] } }; if (h && l.veredito.v === 'nao') l.hist = { ...h, moedas: undefined };
      x.linhas = [...x.linhas.filter((y) => y.carteira !== t.carteira), l]; ordemLinhas(x.linhas); gravar(j);
    }
    x.completa = Date.now(); delete x.lendo; delete x.adiado; delete x.aviso; x.chamadas = (x.chamadas || 0) + gastou; gravar(j);
  } catch (e) { return adiar(1, `Não consegui ler todas agora (${e.message}). Tento de novo em 1 hora.`); }
  const q = (v) => x.linhas.filter((l) => l.veredito.v === v).length; log(`Achar carteiras: ${x.sym} completa, ${x.linhas.length} carteiras lidas: ${q('sim')} vale testar, ${q('obs')} observar, ${q('nao')} não copiar; ${gastou} chamadas`); return x;
}

export async function acharNaMoeda(ad, pedidoAt, { log = console.log, pausa = 250 } = {}) {
  const j = lerAchar(), ant = j.moedas.find((m) => m.pedido === ad), agora = Date.now(), KEY = chave();
  const x = { pedido: ad, pedidoAt, status: 'rodando', etapa: 'Procurando a moeda', at: agora, tentativas: ant?.status === 'rodando' ? (ant.tentativas || 1) + 1 : 1, mint: null, sym: null, chamadas: 0, linhas: [] };
  j.moedas = [x, ...j.moedas.filter((m) => m !== ant)].slice(0, GUARDA);
  const passo = (etapa) => { x.etapa = etapa; gravar(j); }; passo(x.etapa);
  const dx = clienteDx(KEY, pausa, () => { x.chamadas++; });
  try {
    if (!KEY) throw new Error('sem a chave do Dexploit no servidor');
    if (ant?.remedir) { // só as carteiras marcadas, sem gastar o Top 100 de novo
      const solUsd = await getSolUsd().catch(() => null), selet = ler(path.join(dirEst(), 'seletividade.json'), {}).c || {};
      Object.assign(x, { ...ant, status: 'rodando', remedir: undefined, tentativas: x.tentativas });
      for (const l of x.linhas.filter((y) => y.veredito.refazer)) { passo('Medindo de novo com os seus critérios'); try { l.hist = await lerCarteira(dx, l.carteira, { agora, solUsd, lixoDe: (w) => lixoEm(selet, w) }); } catch (e) { log(`Achar carteiras: ${l.carteira.slice(0, 4)}: ${e.message}`); } l.veredito = vereditoAchar(l.hist?.regra === REGRA ? l.hist : null); }
      ordemLinhas(x.linhas); x.status = 'pronto'; x.prontoAt = ant.prontoAt; delete x.etapa; delete x.remedir; gravar(j);
      log(`Achar carteiras: ${x.sym} medida de novo, ${x.linhas.filter((l) => l.veredito.v === 'sim').length} vale testar, ${x.chamadas} chamadas`); return x;
    }
    Object.assign(x, await resolver(ad)); // antes dos limites, para a tela mostrar o nome da moeda (DexScreener não gasta a cota)
    if (j.moedas.filter((m) => m !== x && m.f && diaBr(m.at) === diaBr(agora)).length >= MOEDAS_DIA) throw new Error(`limite de ${MOEDAS_DIA} moedas por dia. Ela entra sozinha amanhã`);
    const c = await dx('/credits'), sobra = restam(c.monthly_remaining, agora); if (sobra != null) j.restam = Math.max(0, sobra - 1);
    if (sobra === 0) throw new Error('a cota do Dexploit deste mês acabou para esta busca. O resto fica guardado para a análise diária');
    passo('Baixando o Top 100');
    const tr = (await dx(`/v2/pnl/tokens/${x.mint}/traders?limit=100`)).traders || []; if (!tr.length) throw new Error('o Dexploit não tem o Top 100 dessa moeda');
    guardarTop100(x.mint, x.sym, tr, 'Achar carteiras');
    const { f, boas } = funil(tr); x.f = f;
    const B = lembrarVencedoras(dirEst(), [...Object.entries(ler(path.join(dirEst(), 'top100.json'), {})), [x.mint, { nome: x.sym, at: agora, traders: tr }]], agora), fila = ordenar(boas, B, x.mint);
    x.base = Object.keys(B.moedas).filter((m) => m !== x.mint).length; x.repetem = fila.filter((t) => t.onde.length).length;
    // histórico já medido com a regra atual nos últimos 7 dias não gasta chamada
    const H = {}; for (const m of j.moedas) for (const l of m.linhas || []) if ((l.hist?.regra === REGRA || (l.hist?.regra === 3 && l.veredito.v === 'nao')) && agora - l.hist.at < HIST_VALE) H[l.carteira] = l.hist;
    const selet = ler(path.join(dirEst(), 'seletividade.json'), {}).c || {}, solUsd = await getSolUsd().catch(() => null);
    let novas = 0, falhas = 0;
    for (const t of fila) {
      let h = H[t.carteira] || null;
      if (!h && novas < MAX_HIST && falhas < 3) { passo(`Lendo o histórico das melhores (${++novas} de ${Math.min(MAX_HIST, fila.length)})`);
        try { h = await lerCarteira(dx, t.carteira, { agora, solUsd, lixoDe: (w) => lixoEm(selet, w), passo: () => passo(`Simulando a cópia nas moedas dela (${novas} de ${Math.min(MAX_HIST, fila.length)})`) }); } catch (e) { falhas++; log(`Achar carteiras: ${t.carteira.slice(0, 4)}: ${e.message}`); } }
      if (!h && !t.onde.length) continue; // sem repetição e sem histórico não há o que mostrar
      x.linhas.push({ ...t, tags: t.tags.filter((y) => y === 'sniper'), hist: h, veredito: vereditoAchar(h) });
    }
    ordemLinhas(x.linhas); x.regra = REGRA;
    if (falhas >= 3) x.aviso = 'O Dexploit falhou em parte das carteiras. Peça de novo mais tarde para completar.';
    x.status = 'pronto';
  } catch (e) { x.status = 'erro'; x.erro = e.message; }
  x.prontoAt = Date.now(); delete x.etapa; gravar(j);
  log(`Achar carteiras: ${x.sym || ad.slice(0, 6)} ${x.status === 'erro' ? `com erro (${x.erro})` : `pronta, ${x.f.ok} de ${x.f.total} dão para copiar, ${x.repetem} se repetem, ${x.linhas.filter((l) => l.veredito.v === 'sim').length} vale testar`}, ${x.chamadas} chamadas`);
  return x;
}

if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (m) => console.log(`${new Date().toISOString().slice(11, 19)} [achar] ${m}`);
  if (!vivo()) {
    mkdirSync(dirEst(), { recursive: true }); writeFileSync(marca(), String(process.pid));
    try { for (let i = 0, p; i < 20 && (p = pendentes(await lerPedidosAchar(), lerAchar())[0]); i++) await acharNaMoeda(p[0], p[1].at, { log });
      const novo = async () => pendentes(await lerPedidosAchar(), lerAchar()).length > 0, prontas = []; for (let i = 0, ad; i < COMPLETAS * 2 && (ad = paraCompletar(lerAchar())[0]); i++) { if (await novo()) break; const x = await completarMoeda(ad, { log, parar: novo }); if (x?.completa) prontas.push(x); }
      if (prontas.length) { const U = Object.values(Object.fromEntries(prontas.flatMap((x) => x.linhas).map((l) => [l.carteira, l]))), q = (v) => U.filter((l) => l.veredito.v === v).length, { avisar } = await import('./push.mjs'); await avisar({ titulo: q('sim') ? `🔎 ${q('sim')} ${q('sim') === 1 ? 'carteira vale' : 'carteiras valem'} testar` : '🔎 Achar carteiras terminou', texto: `${prontas.map((x) => x.sym).join(', ')}: li o histórico de ${U.length} carteiras. ${q('sim')} passaram em tudo e ${q('obs')} ficaram em Observar.`, chave: `achar-completa-${Date.now()}` }).catch(() => 0); } } catch (e) { log(e.message); } finally { rmSync(marca(), { force: true }); }
  }
  process.exit(0);
}
