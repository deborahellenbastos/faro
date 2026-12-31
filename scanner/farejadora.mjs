// 30/12 23:53 (Kerah: "às vezes o método de operação dela não funciona, mas ela é boa em filtrar moedas"): FAREJADORAS 🐕
// Não importa se copiar a carteira dá lucro. Importa quanto as moedas que ELA compra renderiam com a entrada e a saída da Kerah (perfil Kerah).
// Só mede: não segue, não compra e não vende nada. De onde vêm as carteiras:
//  seguida = está na lista hoje | antiga = já foi seguida e saiu, ainda no arquivo da simulação | busca = recusada por "rápida" ou "gira demais" (farejar.json, busca.mjs)
// Como mede: gráfico de 15 s da Jupiter desde o nascimento, entrada "durante a 2ª verde" igual à do teste do jeito dela (meu-jeito.mjs), só de 1 min a
// 2 h depois da 1ª compra da carteira, em moeda de até 6 h, até 3 vezes por moeda, já com 3,5% de custo. O gráfico não mostra donos, dev nem número de compras
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { J, D2, armar, sair } from './meu-jeito.mjs'; import { classificar } from './seletividade.mjs';
const EU = fileURLToPath(import.meta.url), MIN = 60000, H = 60 * MIN, DIA = 24 * H, DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro';
export const F = { atraso: MIN, janela: 2 * H, idade: 6 * H, dias: 14, moedas: 40, porDia: 12, diaMin: 3, diaMax: 100, lixoMax: 35, lixoMinN: 10, minN: 20, minDias: 4, media: 5, confN: 15, confMedia: 3, peso: 20, velas: 1440, pausa: 1200, minutos: 50 };
const ler = (a, v) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return v; } }, gravar = (a, j) => { writeFileSync(`${a}.tmp`, JSON.stringify(j)); renameSync(`${a}.tmp`, a); };
const dia = (t) => new Date(t - 3 * H).toISOString().slice(0, 10), media = (a) => (a.length ? +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(1) : null);
export const ARQ = () => path.join(DIR(), 'farejadora.json'), FILA = () => path.join(DIR(), 'farejar.json');

// Todas as entradas possíveis da moeda, uma por minuto no máximo, sem olhar quem comprou: [hora, resultado %, hora da saída]. Mesma conta do 'durante' (test.mjs confere)
export function entradas(q, fim = Infinity, base = J) {
  const M = [], out = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; u[7].push(x); } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN, [x]]); }
  for (let i = 1; i < M.length; i++) {
    const a = armar(M.slice(0, i), base), V = M[i]; if (a === 'fora') break; if (!a || V[0] !== a.min * MIN) continue;
    const piso = Math.max(a.topo1 * D2.passa, a.nasc, base.mcapMin / 1e9), teto = a.topo1 * D2.corrida; let vol = 0;
    for (const k of V[7]) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; const ent = Math.max(k[1], piso); if (ent > teto) break; if (vol * 60 / seg < a.med) continue;
      const r = k[4] <= ent * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: k[0] + 15000 } : sair(q, ent * 1.01, k[0] + 15000, 'radar', base, fim); out.push([k[0], +Math.min(r.r, 300).toFixed(1), r.at]); break; }
  }
  return out;
}
// As que o Faro pegaria por causa desta carteira: depois da compra dela, uma de cada vez
export function dela(e, at, nasc, c = F, vezes = J.vezes) {
  const o = []; let livre = 0; for (const [t, r, sai] of e) { if (t < at + c.atraso || t > at + c.janela || t - nasc > c.idade || Math.floor(t / MIN) * MIN < livre) continue; o.push([t, r]); livre = sai + MIN; if (o.length >= vezes) break; } return o;
}
// Quais moedas medir: espalhadas pelos dias (uma de cada dia por vez), para não julgar por um dia só
export function escolher(compras, feitas, quantas) {
  const D = new Map(); for (const [m, at] of [...compras].sort((a, b) => b[1] - a[1])) if (!feitas.has(m)) { const d = dia(at); if (!D.has(d)) D.set(d, []); D.get(d).push([m, at]); }
  const out = [], G = [...D.values()]; for (let i = 0; out.length < quantas && G.some((g) => g[i]); i++) for (const g of G) if (g[i] && out.length < quantas) out.push(g[i]); return out;
}
export const ritmo = (compras) => { const d = new Set(compras.map((x) => dia(x[1]))).size; return { dias: d, porDia: d ? +(compras.length / d).toFixed(1) : 0 }; };
// R: { moeda: [hora da compra dela, lixo 0/1/null, nova 0/1, [[hora, %], ...]] }
export function resumir(R, base = 0, desde = null, c = F) {
  const L = Object.values(R), ops = L.flatMap((x) => x[3]).sort((a, b) => a[0] - b[0]), g = ops.map((x) => x[1]), n = g.length, ord = [...g].sort((a, b) => b - a), lx = L.filter((x) => x[1] != null), nv = L.filter((x) => x[2]), h = Math.floor(n / 2), dep = desde ? ops.filter((x) => x[0] > desde).map((x) => x[1]) : [];
  return { moedas: L.length, novas: nv.length, entrou: nv.filter((x) => x[3].length).length, lixo: lx.length ? { n: lx.length, pct: Math.round(lx.filter((x) => x[1]).length / lx.length * 100) } : null,
    n, media: media(g), lucro: n ? Math.round(g.filter((x) => x > 0).length / n * 100) : null, sem1: n > 1 ? media(ord.slice(1)) : null, sem3: n > 3 ? media(ord.slice(3)) : null, m1: media(g.slice(0, h)), m2: media(g.slice(h)), dias: new Set(ops.map((x) => dia(x[0]))).size,
    nota: +((g.reduce((s, x) => s + x, 0) + c.peso * base) / (n + c.peso)).toFixed(1), depois: { n: dep.length, media: media(dep) } }; // nota: com poucas compras fica perto da média de todas, para sorte não subir ao topo
}
export function julgar(x, rt, c = F) {
  const nao = [], obs = [];
  if (x.lixo?.n >= c.lixoMinN && x.lixo.pct > c.lixoMax) nao.push(`compra lixo: ${x.lixo.pct}% das moedas`); else if (!(x.lixo?.n >= c.lixoMinN)) obs.push('falta medir o lixo');
  if (rt.porDia > c.diaMax) nao.push(`compra de tudo: ${Math.round(rt.porDia)} moedas por dia`);
  if (x.n >= c.minN && x.media <= 0) nao.push('as moedas dela dão prejuízo com a sua entrada'); if (nao.length) return { v: 'nao', motivos: nao };
  if (rt.porDia < c.diaMin) obs.push('compra poucas moedas por dia');
  if (x.n < c.minN || x.dias < c.minDias) obs.push(`${x.n} de ${c.minN} entradas medidas${x.dias < c.minDias ? `, em ${x.dias} ${x.dias === 1 ? 'dia' : 'dias'}` : ''}`);
  else if (x.media < c.media) obs.push(`ganho pequeno (mínimo +${c.media}%)`); else if (!(x.m1 > 0 && x.m2 > 0)) obs.push('só deu lucro em metade do período'); else if (!(x.sem1 > 0)) obs.push('sem a melhor moeda dá prejuízo');
  if (obs.length) return { v: 'medindo', motivos: obs };
  return x.depois.n >= c.confN && x.depois.media >= c.confMedia ? { v: 'confirmada', motivos: ['continuou boa em moedas novas, depois de escolhida'] } : { v: 'promissora', motivos: [`falta confirmar em moedas novas (${x.depois.n} de ${c.confN})`] };
}
// carteiras: { endereço: { de, nome, compras: [[moeda, hora], ...] } }. buscar(moeda, até) devolve velas de 15 s
export async function passada({ carteiras, reais = [], E, buscar, salvar = () => {}, log = () => {}, agora = Date.now, espera = (ms) => new Promise((r) => setTimeout(r, ms)), c = F }) {
  const T = agora(), W = (E.W ||= {}), B = (E.base ||= {}), corte = T - c.dias * DIA, quem = {};
  for (const [w, x] of Object.entries(W)) { for (const [m, y] of Object.entries(x.R)) if (y[0] < corte) delete x.R[m]; for (const [m, t] of Object.entries(x.sem || {})) if (t < corte) delete x.sem[m]; if (!carteiras[w] && !Object.keys(x.R).length) delete W[w]; }
  for (const [m, y] of Object.entries(B)) if (y[0] < corte) delete B[m];
  for (const [w, x] of Object.entries(carteiras)) { x.compras = x.compras.filter((y) => y[1] >= corte); x.rt = ritmo(x.compras); x.prontas = x.compras.filter((y) => y[1] < T - c.janela - 10 * MIN); for (const [m, at] of x.prontas) (quem[m] ||= []).push([w, at]); }
  const fila = [], O = { seguida: 0, antiga: 1, busca: 2 };
  const plano = Object.entries(carteiras).filter(([, x]) => x.compras.length && (x.rt.porDia <= c.diaMax || x.de === 'seguida')).map(([w, x]) => { const y = (W[w] ||= { ini: T, R: {}, sem: {} }), feitas = new Set([...Object.keys(y.R), ...Object.keys(y.sem ||= {})]); return { w, de: x.de, L: escolher(x.prontas, feitas, Math.max(0, Math.round(c.moedas + c.porDia * (T - y.ini) / DIA) - feitas.size)) }; }).sort((a, b) => O[a.de] - O[b.de]);
  for (let i = 0; i < c.moedas; i++) for (const p of plano) if (p.L[i]) fila.push(p.L[i][0]); // uma moeda de cada carteira por vez: resultado parcial já serve
  const total = new Set(fila).size, ja = new Set(); let lidas = 0, erros = 0;
  const quadro = () => {
    const bs = resumir(B), linhas = [];
    for (const [w, x] of Object.entries(carteiras)) { const y = W[w]; if (!x.compras.length || (!y && x.rt.porDia <= c.diaMax)) continue;
      const s = resumir(y?.R || {}, bs.media || 0, y?.desde, c), j = julgar(s, x.rt, c); if (y) { if (j.v === 'promissora' && !y.desde) y.desde = agora(); else if (j.v === 'nao') delete y.desde; }
      const mo = new Map(x.compras), rl = reais.filter((r) => mo.get(r.mint) <= r.at && r.at - mo.get(r.mint) <= c.janela); // as compras DE VERDADE dela que vieram de moeda desta carteira
      linhas.push({ carteira: w, nome: x.nome || w.slice(0, 4), de: x.de, ...s, ...x.rt, diasOp: s.dias, desde: y?.desde || null, v: j.v, motivos: j.motivos, real: { n: rl.length, usd: +rl.reduce((a, r) => a + (r.usd || 5) * r.r / 100, 0).toFixed(2) } }); }
    const V = { confirmada: 0, promissora: 1, medindo: 2, nao: 3 }; linhas.sort((a, b) => V[a.v] - V[b.v] || b.nota - a.nota);
    return { at: agora(), regra: c, base: bs, lidas, faltam: Math.max(0, total - lidas), linhas };
  };
  for (const m of fila) {
    if (ja.has(m)) continue; ja.add(m); if (agora() - T > c.minutos * MIN) break;
    const Q = quem[m].sort((a, b) => a[1] - b[1]), at0 = Q[0][1], ult = Math.min(Q[Q.length - 1][1], at0 + 3 * H); let to = Math.min(T, ult + c.janela + 10 * MIN), v;
    try { v = await buscar(m, to); if (v.length >= c.velas && ult > at0) { await espera(c.pausa); v = await buscar(m, to = Math.min(T, at0 + c.janela + 10 * MIN)); } erros = 0; }
    catch (e) { if (++erros >= 5) { log(`parei: ${e.message}`); break; } ja.delete(m); await espera(30000); continue; }
    lidas++; const nasc = v.length && v.length < c.velas ? v[0][0] : null, e = nasc != null && at0 - nasc <= c.idade ? entradas(v, to) : [], v1 = [];
    for (const x of v) { const t = Math.floor(x[0] / MIN) * 60, u = v1[v1.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; } else v1.push([t, x[1], x[2], x[3], x[4]]); }
    for (const [w, at] of Q) {
      const y = W[w]; if (!y || y.R[m] || at + c.janela > to) continue; if (!v.length || v[0][0] > at + 10 * MIN) { y.sem[m] = at; continue; }
      const l = classificar(v1.filter((k) => k[0] * 1000 <= at + 130 * MIN), at, T, true), nova = nasc != null && at - nasc <= c.idade; y.R[m] = [at, l ? (l === 'ok' ? 0 : 1) : null, nova ? 1 : 0, nova ? dela(e, at, nasc, c) : []];
    }
    if (nasc != null && at0 - nasc <= c.idade) B[m] = [at0, null, 1, dela(e, at0, nasc, c)];
    if (lidas % 100 === 0) { salvar(E, quadro()); log(`${lidas} de ${total} moedas lidas`); } await espera(c.pausa);
  }
  const Q = quadro(); salvar(E, Q); return Q;
}
export const buscarJup = async (m, to) => { const r = await fetch(`https://datapi.jup.ag/v2/charts/${m}?interval=15_SECOND&to=${Math.floor(to)}&candles=${F.velas}&type=price&quote=usd`, { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`Jupiter ${r.status}`); return ((await r.json())?.candles || []).map((k) => [k.time * 1000, +k.open, +k.high, +k.low, +k.close, +k.volume || 0]).filter((k) => k.every(Number.isFinite) && k[4] > 0 && k[0] <= to).sort((a, b) => a[0] - b[0]); };
// Junta as três fontes. golpe: carteiras de despejo e devs banidos não entram
export function juntar({ selet = {}, seguidas = [], fila = {}, golpe = new Set(), fontes = {} }) {
  const S = new Map(seguidas.map((x) => [x.endereco, x])), out = {}, ok = (w) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w) && !golpe.has(w);
  for (const [w, M] of Object.entries(selet)) if (ok(w)) out[w] = { de: S.has(w) ? 'seguida' : 'antiga', nome: S.get(w)?.apelido, compras: Object.entries(M).map(([m, x]) => [m, x[0]]) };
  for (const [w, x] of Object.entries(fila)) if (ok(w) && x.compras?.length && !x.fora) { const m = new Map(out[w]?.compras || []); for (const [k, t] of x.compras) m.set(k, Math.min(t, m.get(k) || Infinity)); out[w] = { de: out[w]?.de || (S.has(w) ? 'seguida' : 'busca'), nome: S.get(w)?.apelido, compras: [...m] }; }
  for (const [w, x] of Object.entries(fontes)) if (Object.keys(x.m || {}).length) out[w] = { de: 'seguida', nome: `${x.nome} (só fonte)`, compras: Object.entries(x.m) }; // 31/12: marcada como despejo ou não, o lixo do que a fonte traz é medido
  return out;
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const SAI = process.env.FARO_FAREJA || path.join(path.dirname(EU), '..', 'docs', 'farejadora.json'), log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [farejadora] ${s}`), marca = path.join(DIR(), 'farejadora.pid'); let vivo = false; try { process.kill(Number(readFileSync(marca, 'utf8')) || 1e9, 0); vivo = true; } catch { /* livre */ }
  if (!vivo) { writeFileSync(marca, String(process.pid));
    try {
      const { lerSeguidas } = await import('./manual.mjs'), PD = process.env.FARO_PUSH_DIR || DIR(), auto = ler(path.join(PD, 'devs-bloqueados-auto.json'), {});
      const carteiras = juntar({ selet: ler(path.join(DIR(), 'seletividade.json'), {}).c || {}, seguidas: await lerSeguidas([]), fila: ler(FILA(), {}), golpe: new Set([...Object.keys(auto.creators || {}), ...Object.keys(auto.envolvidos || {})]), fontes: (await import('./fontes.mjs')).lerGuardadas() });
      const J1 = await passada({ carteiras, reais: (ler(path.join(PD, 'jeito.json'), {}).compras || []).filter((x) => x.ok && x.r != null && !x.prova), E: ler(ARQ(), {}), buscar: buscarJup, salvar: (E, q) => { gravar(ARQ(), E); if (q) gravar(SAI, q); }, log });
      const q = (v) => J1.linhas.filter((x) => x.v === v).length;
      log(`${J1.lidas} moedas lidas, faltam ${J1.faltam}. ${J1.linhas.length} carteiras: ${q('confirmada')} confirmadas, ${q('promissora')} promissoras, ${q('medindo')} medindo, ${q('nao')} fora. Média de todas: ${J1.base.media}% em ${J1.base.n} entradas. Melhores: ${J1.linhas.filter((x) => x.v !== 'nao' && x.n >= 5).slice(0, 8).map((x) => `${x.nome} ${x.media}% (${x.n}, lixo ${x.lixo?.pct ?? '-'}%)`).join('; ')}`);
    } catch (e) { log(`erro: ${e.message}`); } finally { rmSync(marca, { force: true }); } }
  process.exit(0);
}
