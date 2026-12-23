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
import { REGRAS } from './candidata.mjs';

const API = 'https://api.dexploit.dev', EU = fileURLToPath(import.meta.url);
// 23/12 (Kerah: "pode aumentar? às vezes me empolgo"): eram 10 moedas por dia. Quem segura agora é a cota do mês (10.000
// chamadas): fica reservado o que a análise diária gasta até o fim do mês e o resto é livre. 40 por dia é só trava de segurança
export const MAX_HIST = 12, MOEDAS_DIA = 40, SALDO_MIN = 500, GUARDA = 40, CUSTO_MOEDA = 2 * (MAX_HIST + 1) + MAX_HIST, GASTO_DIARIO = 150;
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
    // bateu no limite do dia: volta sozinha quando o limite muda ou no dia seguinte
    if (x.status === 'erro' && /^limite de \d+ /.test(x.erro || '')) return p.at > x.pedidoAt || !x.erro.startsWith(`limite de ${MOEDAS_DIA} `) || diaBr(x.at) !== diaBr(Date.now());
    return p.at > x.pedidoAt && (x.status === 'erro' || p.at - x.prontoAt > REFAZER);
  }).sort((a, b) => a[1].at - b[1].at);
}
function vivo() { try { const pid = Number(readFileSync(marca(), 'utf8')); if (!(pid > 0)) return false; process.kill(pid, 0); return true; } catch { return false; } }
export async function vigiarAchar({ log = console.log } = {}) {
  const ped = await lerPedidosAchar(); if (!Object.keys(ped).length || vivo() || !pendentes(ped, lerAchar()).length) return false;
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
const min = (m) => (m < 1 ? 'menos de 1 min' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h`);
export function vereditoAchar(L, { lixo = null } = {}) {
  if (!L) return { v: 'obs', motivos: ['falta ver o histórico completo'] };
  const nao = [], obs = [], V = L.veredito || '';
  if (/^Robô/.test(V)) nao.push((L.vendas || 0) > 5000 ? `robô: ${L.vendas} vendas` : 'robô: segura menos de 1 min');
  else if (/^Sniper/.test(V)) nao.push(L.holdMin != null && L.holdMin < 5 ? `rápida demais: segura ${min(L.holdMin)}` : `rápida demais: ${L.vendas} vendas`);
  if (L.lucroUsd < 0) nao.push('no geral, perde dinheiro');
  if (L.pesoMelhor == null && (L.moedasVendidas ?? L.moedas) > 0) nao.push('perdeu nas últimas operações'); // peso só existe quando a soma dos 14 dias é positiva
  if (L.pesoMelhor != null && L.pesoMelhor >= 0.85) nao.push('o lucro veio de uma moeda só');
  if (lixo?.n >= 15 && lixo.pct > 35) nao.push(`compra lixo: ${lixo.pct}% das moedas morreram em 1 h`);
  if (nao.length) return { v: 'nao', motivos: nao };
  if (L.diasAtivos < 5) obs.push(`operou em só ${L.diasAtivos} dos últimos 14 dias`);
  if ((L.moedasVendidas ?? L.moedas) < REGRAS.copiaMin) obs.push(`só ${L.moedasVendidas ?? L.moedas} moedas vendidas para julgar`);
  if (L.pesoMelhor > 0.5) obs.push(`${Math.round(L.pesoMelhor * 100)}% do lucro veio de uma moeda`);
  if (L.lucroUsd < 500) obs.push('lucro ainda pequeno');
  return obs.length ? { v: 'obs', motivos: obs } : { v: 'sim', motivos: ['lucro espalhado em várias moedas', 'falta medir a cópia na simulação'] };
}

// Link do DexScreener traz o endereço do par; link da pump.fun ou endereço solto traz a moeda
export async function resolver(ad) {
  const pega = async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(10000) }); return r.ok ? await r.json() : null; } catch { return null; } };
  const a = await pega(`https://api.dexscreener.com/latest/dex/pairs/solana/${ad}`), p = a?.pairs?.[0] || a?.pair || (await pega(`https://api.dexscreener.com/tokens/v1/solana/${ad}`))?.[0];
  return { mint: p?.baseToken?.address || ad, sym: p?.baseToken?.symbol || ad.slice(0, 4), mcap: Math.round(p?.marketCap || p?.fdv || 0) || null };
}

export async function acharNaMoeda(ad, pedidoAt, { log = console.log, pausa = 250 } = {}) {
  const j = lerAchar(), ant = j.moedas.find((m) => m.pedido === ad), agora = Date.now(), KEY = chave();
  const x = { pedido: ad, pedidoAt, status: 'rodando', etapa: 'Procurando a moeda', at: agora, tentativas: ant?.status === 'rodando' ? (ant.tentativas || 1) + 1 : 1, mint: null, sym: null, chamadas: 0, linhas: [] };
  j.moedas = [x, ...j.moedas.filter((m) => m !== ant)].slice(0, GUARDA);
  const passo = (etapa) => { x.etapa = etapa; gravar(j); }; passo(x.etapa);
  const dx = async (rota) => { for (let i = 0; ; i++) {
    x.chamadas++; const r = await fetch(API + rota, { headers: { 'X-API-Key': KEY }, signal: AbortSignal.timeout(20000) });
    if (r.status === 429 && i < 1) { await sleep(2000); continue; }
    if (!r.ok) throw new Error(`Dexploit respondeu ${r.status}`); await sleep(pausa); return r.json(); } };
  try {
    if (!KEY) throw new Error('sem a chave do Dexploit no servidor');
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
    // histórico já lido nos últimos 7 dias (análise diária ou outra moeda daqui) não gasta chamada
    const H = {}; for (const l of ler(path.join(dirEst(), 'dex-diario.json'), {}).historico || []) if (agora - Date.parse(`${l.dia}T03:00:00Z`) < HIST_VALE) H[l.carteira] = l;
    for (const m of j.moedas) for (const l of m.linhas || []) if (l.hist && agora - l.hist.at < HIST_VALE) H[l.carteira] = l.hist;
    const selet = ler(path.join(dirEst(), 'seletividade.json'), {}).c || {};
    const lixoDe = (w) => { const v = Object.values(selet[w] || {}); return v.length ? { n: v.length, pct: Math.round(v.filter((y) => y[1] !== 'ok').length / v.length * 100) } : null; };
    let novas = 0, falhas = 0;
    for (const t of fila) {
      let h = H[t.carteira] || null;
      if (!h && novas < MAX_HIST && falhas < 3) { passo(`Lendo o histórico das melhores (${++novas} de ${Math.min(MAX_HIST, fila.length)})`);
        try { h = { ...(await historicoCarteira(dx, t.carteira, { d14: agora - 14 * 86400000, dia: diaBr(agora) })), at: agora }; } catch (e) { falhas++; log(`Achar carteiras: ${t.carteira.slice(0, 4)}: ${e.message}`); } }
      if (!h && !t.onde.length) continue; // sem repetição e sem histórico não há o que mostrar
      x.linhas.push({ ...t, tags: t.tags.filter((y) => y === 'sniper'), hist: h && { at: h.at || Date.parse(`${h.dia}T03:00:00Z`), lucroUsd: h.lucroUsd, acerto: h.acerto, vendas: h.vendas, moedas: h.moedas, moedasVendidas: h.moedasVendidas, moedasLucro: h.moedasLucro, holdMin: h.holdMin, pesoMelhor: h.pesoMelhor, diasAtivos: h.diasAtivos, compraMedianaSol: h.compraMedianaSol, veredito: h.veredito }, veredito: vereditoAchar(h, { lixo: lixoDe(t.carteira) }) });
    }
    const O = { sim: 0, obs: 1, nao: 2 }; x.linhas.sort((a, b) => O[a.veredito.v] - O[b.veredito.v] || !!b.hist - !!a.hist || b.onde.length - a.onde.length);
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
    try { for (let i = 0, p; i < 20 && (p = pendentes(await lerPedidosAchar(), lerAchar())[0]); i++) await acharNaMoeda(p[0], p[1].at, { log }); } catch (e) { log(e.message); } finally { rmSync(marca(), { force: true }); }
  }
  process.exit(0);
}
