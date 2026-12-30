// 23/12 (Kerah e Muse): as duas categorias.
//  ⭐ possível cópia: passa em TODOS os critérios dela na fonte (scanner/criterio.mjs). É candidata, não é para comprar
//  💎 boa de copiar: é ⭐ e passa em duas provas a mais
//     1. gestão que dá para copiar: só com a 1ª compra e uma venda única ela ainda dá lucro (gestaoSimples)
//     2. cópia testada: a cópia simulada (15 s de atraso, custos, stop, sai junto com ela) dá lucro de verdade
//        29/12 (Kerah: "pode sim"): contam também as cópias refeitas nas moedas dos últimos 30 dias (busca.mjs, E.final). Para não premiar
//        sorte: 3 ao vivo no mínimo, 8 moedas fora dos 14 dias da escolha com lucro na média, e com 5 ao vivo dando prejuízo ela não é 💎
// Reavaliada a cada passada: quem piora perde o ícone. O perfil Cópia compra só das 💎 (scanner/seguir-auto.mjs).
// Ninguém é promovido nem perde ícone por falta de medida: fica como está. Mas 💎 sem medida há VENCE dias volta a ⭐
import { K as KC, lerDevs, medirCompra } from './compravel.mjs';
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { avaliar, CUSTO } from './criterio.mjs';
const EU = fileURLToPath(import.meta.url), DIA = 86400000;
export const D = { copias: 30, dias: 10, media: 5, vivas: 3, vivasRuim: 5, foraN: 8, gestaoN: 8, medeDias: 7, venceDias: 14, porDia: 12 };
const DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro';
const SAIDA = () => process.env.FARO_DIAMANTES || path.join(path.dirname(EU), '..', 'docs', 'diamantes.json');
const ler = (a, v) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return v; } };
const gravar = (a, j) => { mkdirSync(path.dirname(a), { recursive: true }); const t = `${a}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(j)); renameSync(t, a); };
const diaBr = (t) => new Date(t - 3 * 3600000).toISOString().slice(0, 10), md = (a) => (a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : null), v1 = (x) => String(x).replace('.', ',');

// 28/12: "feitos" virou "feitosDobra" para o arquivo ser lido mais uma vez, agora com a conta do dobrar
const ARQ_LIDO = 'feitosSeca';
// Livro das cópias simuladas, alimentado pela simulação completa (as moedas saem de lá em ~4 dias; aqui ficam 45).
// Entrada 15 s depois dela, saída "junto": stop -15%, degrau e vende quando ela vende. Igual ao perfil Cópia no essencial
export function anotarCopias(db, agora, dir = DIR()) {
  const a = path.join(dir, 'copias.json'), B = ler(a, { c: {} }); let n = 0;
  for (const m of Object.values(db.moedas)) for (const L of m.an?.linhas || []) {
    if (L.w[0] === '_' || L.e !== '15s' || L.aberta || !Number.isFinite(L.r?.junto) || Math.abs(L.r.junto) > 1e5) continue;
    const c = (B.c[L.w] ||= {}), v = +Math.max(-100, L.r.junto - CUSTO).toFixed(1), d = Number.isFinite(L.r.m100) && L.r.m100 >= -100 ? +Math.max(-100, Math.min(L.r.m100, 100) - CUSTO).toFixed(1) : null; if (c[m.mint]?.[1] !== v || (c[m.mint][2] ?? null) !== d) { c[m.mint] = [L.at, v, d]; n++; }
  }
  for (const [w, c] of Object.entries(B.c)) { const l = Object.entries(c).filter(([, x]) => agora - x[0] < 45 * DIA).sort((x, y) => y[1][0] - x[1][0]).slice(0, 400); if (l.length) B.c[w] = Object.fromEntries(l); else delete B.c[w]; }
  if (n) gravar(a, B); return n;
}
// 29/12: moeda do arquivo que parou de negociar com a liquidez zerada (sim-vida.mjs, congelou). O arquivo não diz em que saída a
// cópia ainda estava dentro, então: sem ter chegado a +100% perde tudo em m100; sem stop e sem venda da carteira perde tudo em junto
export function corrigirSecas(m) {
  const L = m.linhas || m.an?.linhas || []; if (m.fim?.motivo !== 'parou de negociar' || /pump$/.test(m.mint || '')) return L;
  return L.map((x) => { const r = { ...x.r }, vendeu = (m.ev || []).some((e) => e[0] === x.w && e[1] === 'v' && e[2] > x.at); if (r.m100 < 99) r.m100 = -100; if (!vendeu && r.junto > -15) r.junto = -100; return { ...x, r }; });
}
// Arquivo das moedas que já saíram da simulação (um .jsonl.gz por dia): lido uma vez por dia-arquivo, para não começar do zero
export function semearCopias(dirArq, agora, dir = DIR()) {
  const a = path.join(dir, 'copias.json'), feitos = new Set(ler(a, {})[ARQ_LIDO] || []); let nomes = []; try { nomes = readdirSync(dirArq).filter((f) => /^\d{4}-\d\d-\d\d\.jsonl\.gz$/.test(f) && !feitos.has(f)); } catch { return 0; }
  let n = 0; const hoje = diaBr(agora);
  for (const f of nomes) {
    if (Date.parse(`${f.slice(0, 10)}T00:00:00Z`) < agora - 46 * DIA) continue; const moedas = {};
    try { for (const l of gunzipSync(readFileSync(path.join(dirArq, f))).toString('utf8').split('\n')) { if (!l) continue; try { const m = JSON.parse(l); if (m.mint) moedas[m.mint] = { mint: m.mint, an: { linhas: corrigirSecas(m) } }; } catch { /* linha cortada */ } } } catch { continue; }
    n += anotarCopias({ moedas }, agora, dir); if (f.slice(0, 10) < hoje) { const B = ler(a, { c: {} }); B[ARQ_LIDO] = [...(B[ARQ_LIDO] || []), f].slice(-60); gravar(a, B); }
  }
  return n;
}
// A simulação completa só pega as moedas novas. Quem compra moeda mais velha (caso 4P7j: 9 cópias feitas, 0 contadas) só aparece
// na cópia acompanhada ao vivo (prova.mjs, até 60 s de atraso). Conta a 1ª de cada moeda e não troca a que já está no livro
export function somarProva(agora, dir = DIR()) {
  const a = path.join(dir, 'copias.json'), B = ler(a, { c: {} }); let n = 0;
  for (const [w, x] of Object.entries(ler(path.join(dir, 'prova.json'), {}).carteiras || {})) for (const o of x.ops || []) {
    // 29/12: cópia da medida antiga (preço atrasado) sai do livro
    if (o?.mint && o.v !== 2 && B.c[w]?.[o.mint]?.[0] === o.at) { delete B.c[w][o.mint]; n++; }
    if (o?.v !== 2 || !o?.mint || !Number.isFinite(o.pct) || !(agora - o.at < 45 * DIA) || B.c[w]?.[o.mint]) continue; (B.c[w] ||= {})[o.mint] = [o.at, +(Math.max(-100, o.pct - CUSTO)).toFixed(1)]; n++;
  }
  if (n) gravar(a, B); return n;
}
// passado: { desde, copias: { moeda: [hora, %] } }. O livro (simulação e ao vivo) manda quando a moeda está nos dois
export function juntarPassado(livro, passado, agora) {
  const c = {}; for (const [m, x] of Object.entries(passado?.copias || {})) if (agora - x[0] < 45 * DIA) c[m] = x; Object.assign(c, livro || {});
  const ate = passado?.desde || 0, de = ate - 14 * DIA, f = Object.values(c).filter((x) => x[0] < de || x[0] > ate).map((x) => x[1]); return { c, fora: { n: f.length, media: md(f) } };
}
// Cópias ao vivo com o preço justo (prova.mjs, v:2), uma por moeda
export function vivasDe(ops = []) { const v = {}; for (const o of ops) if (o?.v === 2 && o.mint && Number.isFinite(o.pct) && !(o.mint in v)) v[o.mint] = Math.max(-100, o.pct - CUSTO); const g = Object.values(v); return { n: g.length, media: md(g) }; }
export function provaCopia(c, x = null) {
  const l = Object.values(c || {}).sort((a, b) => a[0] - b[0]), g = l.map((x) => x[1]), n = g.length, h = Math.floor(n / 2), dias = new Set(l.map((x) => diaBr(x[0]))).size;
  const r = { n, dias, media: md(g), sem3: n > 3 ? md([...g].sort((a, b) => b - a).slice(3)) : null, m1: md(g.slice(0, h)), m2: md(g.slice(h)), acerto: n ? Math.round(g.filter((x) => x > 0).length / n * 100) : null };
  const falta = [], ruim = [];
  if (n < D.copias) falta.push(`${n} de ${D.copias} cópias`); if (dias < D.dias) falta.push(`${dias} de ${D.dias} dias`);
  if (n >= 10) { if (r.media < D.media) ruim.push(`copiar dá ${v1(r.media)}% por moeda (mínimo +${D.media}%)`); else if (!(r.sem3 > 0)) ruim.push('sem as 3 melhores moedas, copiar dá prejuízo'); else if (!(r.m1 > 0 && r.m2 > 0)) ruim.push('só deu lucro em metade do período'); }
  if (x) {
    if (x.vivas.n < D.vivas) falta.push(`${x.vivas.n} de ${D.vivas} ao vivo`); if (x.fora.n < D.foraN) falta.push(`${x.fora.n} de ${D.foraN} moedas fora da escolha`);
    if (x.vivas.n >= D.vivasRuim && !(x.vivas.media > 0)) ruim.push(`ao vivo, copiar está dando ${v1(x.vivas.media)}% por moeda`); if (x.fora.n >= D.foraN && !(x.fora.media > 0)) ruim.push(`nas moedas fora da escolha, copiar dá ${v1(x.fora.media)}%`);
    Object.assign(r, { vivas: x.vivas, fora: x.fora });
    // 30/12: só vira 💎 (que gasta dinheiro) quem dá lucro nas moedas que o Faro compraria de verdade. compra null = ainda não deu para ler os devs
    if (x.compra !== undefined) {
      const k = x.compra; r.compra = k;
      if (!k?.de) falta.push('ver o dev das moedas dela'); else if (k.n < KC.minN) falta.push(`${k.n} de ${KC.minN} moedas que o Faro compraria`);
      if (k?.n >= KC.minN && !(k.media > 0)) ruim.push(`nas moedas que o Faro compraria, copiar dá ${v1(k.media)}%`);
    }
  }
  return { ...r, ok: !falta.length && !ruim.length, falta, ruim };
}
export function provaGestao(g) {
  if (!g || g.n < D.gestaoN) return { ...(g || { n: 0 }), ok: false, falta: [`${g?.n || 0} de ${D.gestaoN} moedas para medir a gestão`], ruim: [] };
  const ok = g.media > 0 && g.semMelhor > 0; return { ...g, ok, falta: [], ruim: ok ? [] : [`só com 1 compra e 1 venda ela daria ${v1(g.media > 0 ? g.semMelhor : g.media)}%${g.media > 0 ? ' sem a melhor moeda' : ''}: o lucro vem da gestão`] };
}
// 28/12 (Kerah: "colocar 5 dólares e ganhar 100%"): entra 15 s depois, sem stop, e vende em +100%
export function provaDobra(c) {
  const g = Object.values(c || {}).map((x) => x[2]).filter((x) => Number.isFinite(x)), s = g.filter((x) => x >= 100 - CUSTO - 0.05).length;
  return { n: g.length, sim: s, pct: g.length ? Math.round(s / g.length * 100) : null, media: md(g) };
}
export const iconeDe = (ap) => /^(🧪|⭐|💎)/u.exec(String(ap || '').trim())?.[1] || null;
export const nomeDe = (ap) => String(ap || '').trim().replace(/^(🧪|⭐|💎)\s*/u, '').replace(/\s*\(em prova\)\s*$/, '').trim();
// hoje: ícone atual. med: { at, crit, lixo } da última leitura
export function decidir(hoje, med, copias, agora, extra = null) {
  const copia = provaCopia(copias, extra), gestao = provaGestao(med?.crit?.gestao), velha = !med?.at || agora - med.at > D.venceDias * DIA;
  if (!med?.crit) return { icone: hoje === '💎' ? '⭐' : hoje, medida: false, motivos: ['falta medir com os seus critérios'], copia, gestao };
  const md1 = extra?.compra?.mesmoDev, ligada = md1 ? [`${md1.n} de ${md1.de} moedas dela são do mesmo dev: parece ligada a ele`] : [];
  const { nao, obs } = avaliar(med.crit, { lixo: med.lixo }), semMedida = obs.filter((o) => /^(falta medir|histórico de 14|\d+ moedas? parad)/.test(o)), ruins = [...ligada, ...nao, ...obs.filter((o) => !semMedida.includes(o))];
  let icone = ruins.length ? '🧪' : semMedida.length ? (hoje === '💎' ? '⭐' : hoje) : '⭐'; const passou = !ruins.length && !semMedida.length;
  if (passou && !velha && copia.ok && gestao.ok) icone = '💎';
  const motivos = passou ? [...gestao.ruim, ...copia.ruim, ...gestao.falta, ...(copia.falta.length ? [`cópia testada: ${copia.falta.join(' - ')}`] : []), ...(velha ? ['medida antiga, esperando nova leitura'] : [])] : [...ruins, ...semMedida];
  return { icone, medida: true, passou, motivos, copia, gestao };
}
export function filaMedir(seguidas, M, agora, vagas) {
  // 23/12: a única que passou em tudo na análise da Muse é medida primeiro
  const O = { '💎': 0, '⭐': 1, '🧪': 2 }, antes = (w) => (w.endereco === '4P7j1zMQgP5pTwSPmzH9hngRc9UxYQv4dZcKDR56Q3mo' ? 0 : 1);
  return seguidas.filter((w) => iconeDe(w.apelido) && w.ligado !== false && agora - (M[w.endereco]?.tentou || 0) > (M[w.endereco]?.crit ? D.medeDias : 1) * DIA)
    .sort((a, b) => antes(a) - antes(b) || O[iconeDe(a.apelido)] - O[iconeDe(b.apelido)] || (M[a.endereco]?.at || 0) - (M[b.endereco]?.at || 0)).slice(0, Math.max(0, vagas));
}
// deps: { seguidas, medirUma(endereco), renomear(endereco, apelido), avisar, log }
export async function passada({ seguidas, medirUma, renomear, devsDe = null, barrada = () => false, avisar = async () => {}, log = console.log }, agora = Date.now()) {
  const arq = path.join(DIR(), 'categorias.json'), E = ler(arq, { m: {}, uso: {} }), M = E.m, hoje = diaBr(agora); if (E.uso.dia !== hoje) E.uso = { dia: hoje, n: 0 };
  if (medirUma) for (const w of filaMedir(seguidas, M, agora, D.porDia - E.uso.n)) {
    E.uso.n++; const x = (M[w.endereco] ||= {}); x.tentou = agora;
    try { const h = await medirUma(w.endereco); if (h?.crit) Object.assign(x, { at: h.at || agora, crit: h.crit, lixo: h.lixo || null }); } catch (e) { log(`${nomeDe(w.apelido)}: não consegui medir (${e.message})`); if (/cota/.test(e.message)) { x.tentou = 0; break; } }
    gravar(arq, E);
  }
  const C = ler(path.join(DIR(), 'copias.json'), { c: {} }).c, F = ler(path.join(DIR(), 'busca-carteiras.json'), {}).final || {}, V = ler(path.join(DIR(), 'prova.json'), {}).carteiras || {}, linhas = []; // F: prova dos 30 dias (busca.mjs)
  const JT = new Map(seguidas.filter((w) => iconeDe(w.apelido) && w.ligado !== false).map((w) => [w.endereco, juntarPassado(C[w.endereco], F[w.endereco], agora)]));
  const devs = devsDe ? await devsDe([...JT.values()].flatMap((x) => Object.keys(x.c))).catch((e) => { log(`dev das moedas: ${e.message}`); return {}; }) : null;
  for (const w of seguidas) {
    const ic = iconeDe(w.apelido); if (!ic || w.ligado === false) continue; const nome = nomeDe(w.apelido), jt = JT.get(w.endereco), compra = devs ? medirCompra(jt.c, devs, barrada) : undefined, d = decidir(ic, M[w.endereco], jt.c, agora, { fora: jt.fora, vivas: vivasDe(V[w.endereco]?.ops), compra }); let icone = ic;
    if (d.icone !== ic && await renomear(w.endereco, d.icone === '🧪' ? `🧪 ${nome} (em prova)` : `${d.icone} ${nome}`)) {
      icone = d.icone; log(`${nome}: ${ic} virou ${icone} (${d.motivos.join('; ') || 'passou nas duas provas'})`);
      if (icone === '💎') await avisar({ titulo: `💎 Boa de copiar: ${nome}`, texto: `Passou nos seus critérios e nas duas provas. A cópia testada deu ${v1(d.copia.media)}% por moeda em ${d.copia.n} moedas (${d.copia.vivas.n} ao vivo, o resto refeito no gráfico), já com custos. Comece com valor baixo. No perfil Cópia, o robô passa a copiar ela com dinheiro.`, chave: `diamante-${w.endereco}-${hoje}` });
      else if (ic === '💎') await avisar({ titulo: `${nome} perdeu o 💎`, texto: `${d.motivos[0] || 'piorou'}. O robô para de copiar ela com dinheiro.`, chave: `diamante-perdeu-${w.endereco}-${hoje}` });
    }
    const c = M[w.endereco]?.crit; linhas.push({ carteira: w.endereco, nome, icone, medida: d.medida, at: M[w.endereco]?.at || null, passou: !!d.passou, motivos: d.motivos, usdDia: c?.usdDia ?? null, lixo: M[w.endereco]?.lixo?.pct ?? null, gestao: { ok: d.gestao.ok, n: d.gestao.n, media: d.gestao.media ?? null }, copia: { ok: d.copia.ok, n: d.copia.n, dias: d.copia.dias, media: d.copia.media, sem3: d.copia.sem3, vivas: d.copia.vivas, fora: d.copia.fora, compra: compra || null }, dobra: provaDobra(C[w.endereco]), agora14: F[w.endereco]?.passado || null, antes: F[w.endereco]?.antes || null });
  }
  gravar(arq, E); const O = { '💎': 0, '⭐': 1, '🧪': 2 }; linhas.sort((a, b) => O[a.icone] - O[b.icone] || b.passou - a.passou || b.medida - a.medida || (b.copia.media ?? -999) - (a.copia.media ?? -999));
  gravar(SAIDA(), { at: agora, regra: D, custo: CUSTO, linhas }); return linhas;
}

// 27/12: roda dentro de uma função, sem await solto no arquivo. A simulação completa importa este arquivo e o achar.mjs importa ela: com
// o await solto um esperava o outro e o processo saía sem avaliar nada nem avisar (parado de 24/12 02:10 a 27/12)
async function rodar() {
  const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [categorias] ${s}`), marca = path.join(DIR(), 'categorias.rodando');
  let vivo = false; try { process.kill(Number(readFileSync(marca, 'utf8')) || 1e9, 0); vivo = Date.now() - statSync(marca).mtimeMs < 45 * 60000; } catch { /* livre */ }
  if (vivo) log('a passada anterior ainda está rodando');
  if (!vivo) {
    mkdirSync(DIR(), { recursive: true }); writeFileSync(marca, String(process.pid));
    try {
      const [{ lerSeguidas }, A, { chave }, { getSolUsd }, { avisar }] = await Promise.all([import('./manual.mjs'), import('./achar.mjs'), import('./dexploit-diario.mjs'), import('./api.mjs'), import('./push.mjs')]);
      const sem = semearCopias(process.env.FARO_SIM_ARQUIVO || path.join(DIR(), 'sim-arquivo'), Date.now()); if (sem) log(`cópias antigas lidas do arquivo: ${sem}`);
      const viva = somarProva(Date.now()); if (viva) log(`cópias ao vivo somadas: ${viva}`);
      const porta = Number(process.env.FARO_PAINEL_PORTA || 8080), KEY = chave(), agora = Date.now(); let chamadas = 0, podeMedir = !!KEY;
      const dx = A.clienteDx(KEY, 250, () => { chamadas++; }), solUsd = await getSolUsd().catch(() => null), selet = ler(path.join(DIR(), 'seletividade.json'), {}).c || {};
      const B = await import('./bloqueio.mjs').catch(() => null), NEGRA = B ? await B.lerBloqueio({ forcar: true }) : null;
      let primeira = true;
      const medirUma = async (w) => { if (primeira) { primeira = false; const c = await dx('/credits'); podeMedir = c.monthly_remaining == null || c.monthly_remaining > A.SALDO_MIN; } if (!podeMedir) throw new Error('cota do Dexploit no fim'); return A.lerCarteira(dx, w, { agora: Date.now(), solUsd, lixoDe: (x) => A.lixoEm(selet, x) }); };
      const renomear = async (endereco, apelido) => { try { if (!(await lerSeguidas([])).some((w) => w.endereco === endereco)) return false; /* saiu da lista enquanto media: não volta */ const r = await fetch(`http://127.0.0.1:${porta}/radar/seguir`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `https://127.0.0.1:${porta}` }, body: JSON.stringify({ endereco, apelido }), signal: AbortSignal.timeout(10000) }), j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) throw new Error(`HTTP ${r.status}`); return true; } catch (e) { log(`não consegui renomear ${endereco.slice(0, 4)} (${e.message})`); return false; } };
      const l = await passada({ seguidas: await lerSeguidas([]), medirUma: KEY ? medirUma : null, renomear, devsDe: (l) => lerDevs(l, { log }), barrada: B ? (dev, m) => !!B.motivoBloqueio({ mint: m, creator: dev }, NEGRA) : undefined, avisar, log }, agora), q = (i) => l.filter((x) => x.icone === i).length;
      log(`${q('💎')} 💎, ${q('⭐')} ⭐, ${q('🧪')} 🧪; ${l.filter((x) => x.medida).length} de ${l.length} medidas, ${chamadas} chamadas`);
    } catch (e) { log(`erro: ${e.message}`); } finally { rmSync(marca, { force: true }); }
  }
  process.exit(0);
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) rodar().catch((e) => { console.log(`[categorias] erro: ${e.message}`); process.exit(1); });
