// 30/12 (Kerah): TESTE do jeito dela de comprar, nas moedas que o Faro já guardou. NÃO COMPRA NADA, só mede.
// Regra dela: moeda estava caindo, voltou a ter volume e fechou a 2ª vela verde seguida. Market cap de US$ 5 mil ou mais. Caiu mais de 60% do
// topo: fora de vez. Stop de -15%. Se montar outra entrada, pode comprar de novo a mesma moeda.
// O gráfico passado só tem preço e volume: "50 compras" e "mais compras que vendas" viram volume mínimo em 5 min. O dev também não entra na conta.
import { readFileSync, writeFileSync, renameSync, readdirSync } from 'node:fs'; import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto'; import { fileURLToPath } from 'node:url'; import path from 'node:path';
export const J = { verdes: 2, tf: 1, quedaMin: 15, quedaMax: 60, mcapMin: 5000, vol5: 1500, vezes: 3, stop: 15, deslize: 3, custo: 3.5, horas: 6 };
// VAR: vela de 1 ou 5 min, compra na 1ª, 2ª ou 3ª verde, e três saídas
export const VAR = [1, 5].flatMap((tf) => [1, 2, 3].flatMap((verdes) => ['radar', 'm30', 'm50'].map((saida) => ({ id: `${tf}min-${verdes}verde-${saida}`, tf, verdes, saida }))));
const MIN = 60000;
export function juntar(c, tf) {
  if (tf === 1) return c.map((x) => [...x, x[0] + MIN]); const o = [];
  for (const x of c) { const t = Math.floor(x[0] / (tf * MIN)) * tf * MIN, u = o[o.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; } else o.push([t, x[1], x[2], x[3], x[4], x[5], t + tf * MIN]); }
  return o;
}
// Olha só velas FECHADAS até a última de v. Devolve 'fora' (caiu demais, nunca mais), null (ainda não) ou { px, queda }
export function sinal(v, o = J, supply = 1e9) {
  const n = v.length; let it = 0; for (let i = 0; i < n; i++) if (v[i][2] >= v[it][2]) it = i;
  let topo = 0; for (const x of v) { if (topo > 0 && x[0] - v[0][0] >= (o.livreMin || 0) * MIN && (o.porCorpo ? x[4] : x[3]) < topo * (1 - o.quedaMax / 100)) return 'fora'; topo = Math.max(topo, o.porCorpo ? Math.max(x[1], x[4]) : x[2]); } // porCorpo (Kerah, 01/01/2027 21:00, WAR): a queda conta só pelo corpo da vela formada (abriu e fechou), não pelo pavio. Ligado na compra de verdade (jeito.mjs)
  if (n < o.verdes + 1) return null; const verde = (x) => x[4] > x[1], G = v.slice(-o.verdes), red = v[n - o.verdes - 1];
  if (!G.every(verde) || !(red[4] < red[1]) || G.some((x, i) => i && !(x[4] > G[i - 1][4]))) return null;
  const ult = v[n - 1], queda = (1 - Math.min(v[it][4], ...v.slice(it + 1).map((x) => x[3])) / v[it][2]) * 100; // 01/01/2027 (Paradigm, "caiu 84%" e eram 58%): a mínima da vela do topo pode ser de antes da alta
  if (it >= n - o.verdes || queda < o.quedaMin || ult[4] * supply < o.mcapMin) return null;
  if (!o.volLivre && !(ult[5] >= red[5])) return null; const v5 = v.filter((x) => x[6] > ult[6] - 5 * MIN).reduce((s, x) => s + x[5], 0); if (v5 < o.vol5) return null;
  return { px: ult[4], at: ult[6], queda };
}
// 30/12 14:26 (Kerah): comprar DURANTE a 2ª verde, quando o preço passa do topo da 1ª. f = velas de 1 min fechadas; a última é a 1ª verde depois da queda.
// null = não é a hora, 'fora' = caiu mais de 60%, ou { topo1, med (volume médio das 3 últimas), nasc (abertura do 1º candle do gráfico), queda, min }
export const D2 = { passa: 1.02, corrida: 1.25 };
export function armar(f, o = J) {
  const s = f.length ? sinal(f, { ...o, verdes: 1, volLivre: true, vol5: 0, mcapMin: 0 }) : null; if (!s || s === 'fora') return s;
  const u = f[f.length - 1], t = f.slice(-3); return { topo1: u[2], med: t.reduce((a, x) => a + x[5], 0) / t.length, nasc: f[0][1], queda: s.queda, min: Math.floor(u[6] / MIN) };
}
// c1 = velas de 1 min depois da compra. Dentro da mesma vela o stop é conferido ANTES da alta (o pior caso)
export function sair(c1, ent, at, saida, o = J, fim = Infinity) {
  let topo = ent, linha = 0, meia = null; const r = (px) => (px / ent - 1) * 100, fecha = (px, h, por) => ({ r: Math.max(-100, (meia == null ? r(px) : (meia + r(px)) / 2)) - o.custo, at: h, por }), cai = (x, L) => Math.min(L, x[1]) * (1 - o.deslize / 100);
  for (const x of c1) {
    if (x[0] < at) continue; const st = Math.max(ent * (1 - o.stop / 100), linha); if (x[3] <= st) return fecha(cai(x, st), x[0], linha ? 'stop móvel' : 'stop');
    const meta = saida === 'm30' ? 30 : saida === 'm50' ? 50 : saida === 'm100' ? 100 : 0; if (meta && r(x[2]) >= meta) return fecha(ent * (1 + meta / 100), x[0], 'meta');
    if (!meta) { if (meia == null && r(x[2]) >= 100) meia = 100; topo = Math.max(topo, x[4]); if (r(topo) >= 20) linha = Math.max(linha, ent * 1.05, topo * 0.88); }
  }
  const u = c1[c1.length - 1]; if (!u || u[0] < at || fim - u[0] > 10 * MIN) return { r: (meia == null ? -100 : 0) - (meia == null ? 0 : o.custo), at: fim, por: 'parou de negociar' }; // ninguém para comprar
  return fecha(u[4], u[0], 'fim do gráfico');
}
export function simular(c, V, base = J, fim = Infinity) {
  const o = { ...base, ...V }, v = juntar(c, o.tf), ops = []; let livre = 0;
  for (let i = 0; i < v.length && ops.length < o.vezes; i++) {
    const s = sinal(v.slice(0, i + 1), o); if (s === 'fora') break; if (!s || s.at < livre) continue;
    const x = sair(c, s.px, s.at, V.saida, o, fim); ops.push({ r: +x.r.toFixed(1), por: x.por, at: s.at }); livre = x.at + MIN;
  }
  return ops;
}
// Teste 2, com velas de 15 s: 'durante' (a regra nova), 'fecha' (2ª verde fechada, com os mesmos limites) e 'antes' (2ª fechada, como estava no ar)
export function simular15(q, base = J, fim = Infinity) {
  const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN]); }
  const out = {}, vend = (ent, at) => sair(q, ent, at, 'radar', base, fim);
  for (const id of ['durante', 'fecha', 'antes']) {
    const ops = []; let livre = 0;
    for (let i = 1; i < M.length && ops.length < base.vezes; i++) {
      const f = M.slice(0, i), a = armar(f, base); if (a === 'fora') break; if (!a || M[i][0] !== a.min * MIN || M[i][0] < livre) continue; // a 2ª vela tem de ser a do minuto seguinte
      const V = M[i], piso = Math.max(a.topo1 * D2.passa, a.nasc, base.mcapMin / 1e9), teto = a.topo1 * D2.corrida; let r = null;
      if (id === 'durante') { let vol = 0; for (const k of q) { if (k[0] < V[0] || k[0] >= V[6]) continue; vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; const ent = Math.max(k[1], piso); if (ent > teto) break; if (vol * 60 / seg < a.med) continue;
        r = k[4] <= ent * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: k[0] + 15000, por: 'stop' } : vend(ent * 1.01, k[0] + 15000); break; } }
      else { const s = sinal(M.slice(0, i + 1), { ...base, verdes: 2, vol5: 0 }); if (!s || s === 'fora') continue; if (id === 'fecha' && (s.px < piso || s.px > teto)) continue; r = vend(s.px, s.at); }
      if (r) { ops.push(+r.r.toFixed(1)); livre = r.at + MIN; }
    } if (ops.length) out[id] = ops;
  }
  return out;
}
export const VAR2 = [{ id: 'durante' }, { id: 'fecha' }, { id: 'antes' }];
// 30/12 16:45 (Kerah, MogOffs): "quando é grande assim o volume a gente deveria ter entrado". forca = volume da 1ª verde dividido pela mediana das 10 velas de antes.
//   durante = regra de hoje; forte3/forte5 = só se a 1ª verde veio com 3x/5x; alto5 = com 5x, aceita até 60% acima da 1ª verde (hoje é 25%)
//   expl3/expl5 = compra DENTRO da 1ª verde, assim que o volume dela já passou de 3x/5x e o preço passou do topo da vela vermelha de antes
export const VAR3 = ['durante', 'forte3', 'forte5', 'alto5', 'expl3', 'expl5'].map((id) => ({ id }));
// 30/12 17:01 (Kerah, PNN): caiu mais de 60% (fora de vez hoje) e depois explodiu. volta3/volta5/volta10 = só moedas que já caíram mais de 60%, compra dentro da
// 1ª verde com 3x/5x/10x o volume normal. salto5/salto10/salto20 = qualquer moeda, caída ou não, no minuto em que o volume salta. Todas pedem US$ 1.000 no minuto
// 17:11 (ideia dela): fechou3/fechou5/fechou10 = depois da correção (mesmo de mais de 60%), espera a vela verde da explosão FECHAR com 3x/5x/10x e compra na abertura da seguinte
export const VAR4 = ['fechou3', 'fechou5', 'fechou10', 'volta3', 'volta5', 'volta10', 'salto5', 'salto10', 'salto20'].map((id) => ({ id }));
// 30/12 17:15 (Kerah, ONEFOLD: "tava acima da entrada, saiu completamente"): a MESMA entrada de hoje com stops móveis diferentes. sAxB = liga em +A% e fica B% abaixo do topo.
// meia = quando o stop móvel de hoje bate vende metade; o resto segue até 25% abaixo do topo ou voltar à entrada
export const SAIDAS = { s20x12: { liga: 20, dist: 12, min: 5 }, s20x18: { liga: 20, dist: 18, min: 5 }, s20x25: { liga: 20, dist: 25, min: 3 }, s30x18: { liga: 30, dist: 18, min: 8 }, s30x25: { liga: 30, dist: 25, min: 5 }, s50x25: { liga: 50, dist: 25, min: 10 }, meia: { liga: 20, dist: 12, min: 5, meia: 25 } };
export const VAR5 = Object.keys(SAIDAS).map((id) => ({ id }));
// 31/12 16:34 (Kerah: "Pode fazer", depois de SAM +100% e GABL +83%, que foram a +549% e +1.619%): deixar um pedaço correr. Até +100% igual a hoje; em +100% vende metade (parte)
// e o resto só sai se cair B% do topo ou voltar à entrada. folga50 = antes disso, o stop móvel só liga em +50% e fica 25% abaixo do topo
export const CORRE = { corre40: { ...SAIDAS.s20x12, corre: 40 }, corre50: { ...SAIDAS.s20x12, corre: 50 }, corre60: { ...SAIDAS.s20x12, corre: 60 }, corre50quarto: { ...SAIDAS.s20x12, corre: 50, parte: 0.75 }, folga50corre50: { ...SAIDAS.s50x25, corre: 50 } };
export function sairCom(c1, ent, at, S, o = J, fim = Infinity) {
  let topo = ent, linha = 0, resto = 1, soma = 0, dobrou = false, solta = false, corre = false; const r = (px) => (px / ent - 1) * 100, tira = (px, f) => { soma += r(px) * f; resto -= f; }, fecha = (px, h, por) => { tira(px, resto); return { r: Math.max(-100, soma) - o.custo, at: h, por }; };
  for (const x of c1) {
    if (x[0] < at) continue; const st = Math.max(ent * (1 - o.stop / 100), linha), cai = Math.min(st, x[1]) * (1 - o.deslize / 100);
    if (x[3] <= st) { if (S.meia && linha > 0 && !solta) { tira(cai, resto / 2); solta = true; linha = Math.max(ent, topo * (1 - S.meia / 100)); if (x[4] <= linha) return fecha(Math.min(linha, x[4]) * (1 - o.deslize / 100), x[0], 'stop móvel'); continue; } return fecha(cai, x[0], linha ? 'stop móvel' : 'stop'); }
    if (!dobrou && r(x[2]) >= 100) { dobrou = true; tira(ent * 2, S.parte || resto / 2); if (S.corre) { corre = true; linha = ent; } } topo = Math.max(topo, x[4]);
    if (corre) linha = Math.max(linha, topo * (1 - S.corre / 100)); else if (r(topo) >= S.liga) linha = Math.max(linha, solta ? topo * (1 - S.meia / 100) : Math.max(ent * (1 + S.min / 100), topo * (1 - S.dist / 100)));
  }
  const u = c1[c1.length - 1]; if (!u || u[0] < at || fim - u[0] > 10 * MIN) return { r: Math.max(-100, soma - 100 * resto) - o.custo, at: fim, por: 'parou de negociar' }; return fecha(u[4], u[0], 'fim do gráfico');
}
export function simularSaidas(q, base = J, fim = Infinity) { // cada saída roda a sequência inteira de compras, porque a hora da venda muda a próxima entrada
  const out = {}; for (const { id } of VAR5) { const v = simularVol(q, base, fim, [{ id: 'durante' }], (ent, at) => sairCom(q, ent, at, SAIDAS[id], base, fim)).durante; if (v) out[id] = v; } return out;
}
// 31/12 16:34: moeda que caiu mais de 60% (hoje sai de vez) e voltou. As 4 que mais subiram no dia fizeram isso. Difere das volta3/5/10 (que perderam 4,5% a 6,6%): não compra no susto.
// voltaRegra = esquece o topo antigo e usa a regra de hoje a partir do fundo; dobrou = compra quando fecha no dobro do fundo, com US$ 1.000 no minuto; dobrouForca = o mesmo com 3x o volume normal
export function simularVolta(q, base = J, fim = Infinity, S = SAIDAS.s20x12) {
  const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN]); }
  const out = {}, P = new Map(); for (const k of q) { const t = Math.floor(k[0] / MIN) * MIN; if (!P.has(t)) P.set(t, []); P.get(t).push(k); }
  const bate = (k, ent) => (k[4] <= ent * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: k[0] + 15000 } : sairCom(q, ent * 1.01, k[0] + 15000, S, base, fim));
  for (const id of ['voltaRegra', 'dobrou', 'dobrouForca']) {
    const ops = []; let livre = 0, topo = 0, ini = -1, fundo = Infinity, usado = false;
    for (let i = 0; i < M.length && ops.length < base.vezes; i++) {
      const V = M[i];
      if (ini >= 0 && V[0] >= livre) { let r = null;
        if (id === 'voltaRegra') { const b = M[ini], g = [[b[0], b[4], b[4], b[3], b[4], b[5], b[6]], ...M.slice(ini + 1, i)], a = armar(g, base);
          if (a && a !== 'fora' && V[0] === a.min * MIN) { const piso = Math.max(a.topo1 * D2.passa, M[0][1], base.mcapMin / 1e9), teto = a.topo1 * D2.corrida; let vol = 0;
            for (const k of P.get(V[0]) || []) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; const ent = Math.max(k[1], piso); if (ent > teto) break; if (vol * 60 / seg < a.med) continue; r = bate(k, ent); break; } } }
        else if (!usado) { let vol = 0; for (const k of P.get(V[0]) || []) { vol += k[5]; if (k[4] < Math.max(fundo * 2, M[0][1], base.mcapMin / 1e9) || !(k[4] > V[1]) || vol < 1000 || (id === 'dobrouForca' && forcaVol(vol, M.slice(0, i)) < 3)) continue; r = bate(k, k[4]); usado = true; break; } }
        if (r) { ops.push(+r.r.toFixed(1)); livre = r.at + MIN; } }
      if (ini >= 0 && V[3] < fundo) { ini = i; fundo = V[3]; usado = false; } // fundo novo: recomeça daqui
      else if (ini < 0 && topo > 0 && V[3] < topo * (1 - base.quedaMax / 100)) { ini = i; fundo = V[3]; }
      topo = Math.max(topo, V[2]);
    } if (ops.length) out[id] = ops;
  }
  return out;
}
export const VAR7 = ['s20x12', 's50x25', ...Object.keys(CORRE), 'voltaRegra', 'dobrou', 'dobrouForca', 'voltaRegraCorre', 'dobrouCorre', 'dobrouForcaCorre'].map((id) => ({ id }));
export function simular7(q, base = J, fim = Infinity) { // as saídas com a entrada de hoje; as voltas com a saída de hoje e com corre50
  const out = {}; for (const [id, S] of Object.entries({ s20x12: SAIDAS.s20x12, s50x25: SAIDAS.s50x25, ...CORRE })) { const v = simularVol(q, base, fim, [{ id: 'durante' }], (ent, at) => sairCom(q, ent, at, S, base, fim)).durante; if (v) out[id] = v; }
  Object.assign(out, simularVolta(q, base, fim)); for (const [k, v] of Object.entries(simularVolta(q, base, fim, CORRE.corre50))) out[`${k}Corre`] = v; return out;
}
const mediana = (a) => { const s = [...a].sort((x, y) => x - y), k = s.length >> 1; return s.length ? (s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2) : 0; };
export const forcaVol = (vol, antes) => { const m = mediana(antes.slice(-10).map((x) => x[5])); return antes.length >= 3 && m > 0 ? vol / m : 0; };
export function simularVol(q, base = J, fim = Infinity, VS = VAR3, sai = null) {
  const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN]); }
  const out = {}, bate = (k, ent) => (k[4] <= ent * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: k[0] + 15000, por: 'stop' } : sai ? sai(ent * 1.01, k[0] + 15000) : sair(q, ent * 1.01, k[0] + 15000, 'radar', base, fim)), dentro = (V) => q.filter((k) => k[0] >= V[0] && k[0] < V[6]);
  for (const { id } of VS) {
    const volta = id.startsWith('volta'), livreQueda = volta || id.startsWith('salto'), ops = [], fs = [], quer = Number(id.match(/\d+$/)?.[0] || 0), info = []; let livre = 0, inf = null;
    for (let i = 1; i < M.length && ops.length < base.vezes; i++) {
      const f = M.slice(0, i), V = M[i]; if (V[0] < livre) continue; let r = null, F = 0;
      if (volta) { let tp = 0, caiu = false; for (const x of f) { if (tp > 0 && x[3] < tp * (1 - base.quedaMax / 100)) caiu = true; tp = Math.max(tp, x[2]); } if (!caiu) continue; }
      if (id.startsWith('fechou')) { const G = f[i - 1], an = f.slice(0, -1), red = an[an.length - 1]; if (an.length < 3 || V[0] !== G[6] || !(G[4] > G[1])) continue;
        const topo = Math.max(...an.map((x) => x[2])); F = forcaVol(G[5], an); if (F < quer || G[5] < 1000 || red[4] > topo * (1 - base.quedaMin / 100) || G[4] < Math.max(red[2], f[0][1], base.mcapMin / 1e9)) continue;
        const k = dentro(V)[0]; if (k) r = bate(k, k[1]); }
      else if (livreQueda || id.startsWith('expl')) { const red = f[i - 1]; let g = null; for (const k of dentro(V)) {
        g = g ? [V[0], g[1], Math.max(g[2], k[2]), Math.min(g[3], k[3]), k[4], g[5] + k[5], V[6]] : [V[0], k[1], k[2], k[3], k[4], k[5], V[6]]; F = forcaVol(g[5], f); if (F < quer || (livreQueda && g[5] < 1000)) continue;
        if (k[4] < Math.max(red[2] * D2.passa, f[0][1], base.mcapMin / 1e9)) continue; if (livreQueda) { if (!(k[4] > g[1])) continue; } else { const a = armar([...f, g], base); if (!a || a === 'fora') break; } r = bate(k, k[4]); break; } }
      else { const a = armar(f, base); if (a === 'fora') break; if (!a || V[0] !== a.min * MIN) continue; F = forcaVol(f[i - 1][5], f.slice(0, -1)); if (F < quer) continue;
        const piso = Math.max(a.topo1 * D2.passa, a.nasc, base.mcapMin / 1e9), teto = a.topo1 * (id === 'alto5' ? 1.6 : D2.corrida); let vol = 0;
        for (const k of dentro(V)) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; const ent = Math.max(k[1], piso); if (ent > teto) break; if (vol * 60 / seg < a.med) continue; inf = [Math.round(a.queda), Math.round(vol * 60 / seg), seg, Math.round(ent * 1e9), Math.round((k[0] - q[0][0]) / MIN), Math.round((ent / a.topo1 - 1) * 100)]; r = bate(k, ent); break; } }
      if (r) { ops.push(+r.r.toFixed(1)); fs.push(+F.toFixed(1)); info.push(inf); livre = r.at + MIN; }
    } if (ops.length) { out[id] = ops; out[`${id}Forca`] = fs; if (base.info) out[`${id}Info`] = info; }
  }
  return out;
}
// 30/12 23:00 (Kerah: "tu achou algum padrão que dê pra evitar?"): a regra de hoje separada pelo tamanho da queda antes da entrada, pelo dinheiro negociado no minuto
// (US$, no ritmo de 60 s), pela vez da compra e pela hora dentro da vela
export function faixas(R) {
  const L = R.flatMap((x) => (x.v.durante || []).map((r, i) => ({ r: Math.min(r, 300), dia: x.dia, vez: i + 1, q: x.v.duranteInfo?.[i]?.[0], u: x.v.duranteInfo?.[i]?.[1], s: x.v.duranteInfo?.[i]?.[2] }))).filter((x) => x.q != null);
  const c = (f) => { const a = L.filter(f), n = a.length; return { n, media: n ? +(a.reduce((s, x) => s + x.r, 0) / n).toFixed(1) : null, lucro: n ? Math.round(a.filter((x) => x.r > 0).length / n * 100) : null }; };
  return { todas: c(() => true), 'queda<30': c((x) => x.q < 30), 'queda30-40': c((x) => x.q >= 30 && x.q < 40), 'queda40-50': c((x) => x.q >= 40 && x.q < 50), 'queda50+': c((x) => x.q >= 50), 'us<800': c((x) => x.u < 800), 'us800-2000': c((x) => x.u >= 800 && x.u < 2000), 'us2000-4000': c((x) => x.u >= 2000 && x.u < 4000), 'us4000+': c((x) => x.u >= 4000), vez1: c((x) => x.vez === 1), vez2: c((x) => x.vez === 2), vez3: c((x) => x.vez === 3), 'seg<=30': c((x) => x.s <= 30), 'seg>30': c((x) => x.s > 30), 'queda<50 e us800+': c((x) => x.q < 50 && x.u >= 800) };
}
export function resumo(R, VS = VAR, teto = 300) { // R: [{ dia, v: { id: [r, r2, ...] } }]
  const med = (a) => (a.length ? +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(1) : null), dias = [...new Set(R.map((x) => x.dia))].sort(), meio = dias[Math.floor(dias.length / 2)], S = {};
  for (const { id } of VS) { const a = [], b = [], p = [], re = []; for (const x of R) (x.v[id] || []).forEach((r0, k) => { const r = Math.min(r0, teto); a.push(r); (x.dia < meio ? b : p).push(r); if (k) re.push(r); });
    const ord = [...a].sort((x, y) => y - x); S[id] = { n: a.length, media: med(a), lucro: a.length ? Math.round(a.filter((r) => r > 0).length / a.length * 100) : null, sem10: med(ord.slice(Math.ceil(ord.length * 0.1))), antes: med(b), depois: med(p), denovo: { n: re.length, media: med(re) } }; }
  return S;
}
export function escolher(dir, agora, dias = 14, max = 1500, mcap = J.mcapMin) { // moedas do arquivo que já valeram US$ 5 mil ou mais, em ordem embaralhada e fixa
  const M = new Map(); for (const f of readdirSync(dir).filter((x) => /^\d{4}-\d\d-\d\d\.jsonl\.gz$/.test(x) && Date.parse(`${x.slice(0, 10)}T00:00:00Z`) > agora - (dias + 1) * 86400000))
    for (const l of gunzipSync(readFileSync(path.join(dir, f))).toString().split('\n')) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; } const w = r.vida || {}; if (r.criada > 0 && w.nascPx * (1 + (w.topoPctNasc || 0) / 100) * 1e9 >= mcap) M.set(r.mint, { mint: r.mint, criada: r.criada }); }
  const h = (m) => createHash('md5').update(m).digest('hex'); return [...M.values()].map((x) => [h(x.mint), x]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(0, max).map((x) => x[1]);
}
const EU = fileURLToPath(import.meta.url), DIR = () => process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro'; export const ARQ = () => path.join(DIR(), 'meu-jeito.json');
export async function passada({ moedas, E, buscar, salvar, sim = null, VS = VAR, horas = J.horas, log = () => {}, agora = Date.now, espera = (ms) => new Promise((r) => setTimeout(r, ms)), pausa = 400, teto = 300 }) {
  const ja = new Set((E.R ||= []).map((x) => x.m)); let seguidas = 0;
  for (const m of moedas) {
    if (ja.has(m.mint)) continue; const fim = Math.min(agora(), m.criada + horas * 3600000);
    try { const c = (await buscar(m.mint, fim)).filter((x) => x[0] >= m.criada - MIN && x.every(Number.isFinite)).sort((a, b) => a[0] - b[0]); seguidas = 0;
      let v = {}; if (sim) { if (c.length >= 8) v = sim(c, fim); } else if (c.length >= 3) for (const V of VAR) { const r = simular(c, V, J, fim).map((x) => x.r); if (r.length) v[V.id] = r; } E.R.push({ m: m.mint, dia: new Date(m.criada).toISOString().slice(0, 10), velas: c.length, v });
    } catch (e) { if (++seguidas >= 5) { log(`parei: ${e.message}`); break; } await espera(30000); continue; }
    if (E.R.length % 100 === 0) { E.at = agora(); E.S = resumo(E.R, VS, teto); salvar(E); if (sim) log(`${E.R.length} de ${moedas.length} moedas. ${VS.map((x) => `${x.id}: ${E.S[x.id].n} compras, média ${E.S[x.id].media}%, ${E.S[x.id].lucro}% com lucro`).join('; ')}`); else { const b = E.S['1min-2verde-radar'], d = E.S['5min-2verde-radar']; log(`${E.R.length} de ${moedas.length} moedas. Até aqui, 2ª verde: 1 min ${b.n} compras, média ${b.media}%, ${b.lucro}% com lucro; 5 min ${d.n}, média ${d.media}%, ${d.lucro}% com lucro`); } } await espera(pausa);
  }
  E.at = agora(); E.S = resumo(E.R, VS, teto); E.total = moedas.length; E.pronto = moedas.every((m) => E.R.some((x) => x.m === m.mint)); salvar(E); return E;
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [meu jeito] ${s}`), salvar = (E) => { const t = `${ARQ()}.tmp`; writeFileSync(t, JSON.stringify(E)); renameSync(t, ARQ()); };
  let E = {}; try { E = JSON.parse(readFileSync(ARQ(), 'utf8')); } catch { /* primeira vez */ }
  try {
    if (!E.moedas) { E.moedas = escolher(process.env.FARO_SIM_ARQUIVO || path.join(DIR(), 'sim-arquivo'), Date.now()); salvar(E); }
    const r = await passada({ moedas: E.moedas, E, salvar, log, buscar: async (m, to) => { const q = await fetch(`https://datapi.jup.ag/v2/charts/${m}?interval=1_MINUTE&to=${to}&candles=360&type=price&quote=usd`, { signal: AbortSignal.timeout(12000) }); if (!q.ok) throw new Error(`Jupiter ${q.status}`); return ((await q.json())?.candles || []).map((c) => [c.time * 1000, +c.open, +c.high, +c.low, +c.close, +c.volume || 0]); } });
    const b = r.S['1min-2verde-radar'], d = r.S['5min-2verde-radar']; log(`${r.pronto ? 'PRONTO' : 'parcial'}, ${r.R.length} moedas. 2ª verde de 1 min: ${b.n} compras, média ${b.media}%, ${b.lucro}% com lucro. 2ª verde de 5 min: ${d.n}, média ${d.media}%, ${d.lucro}% com lucro`);
  } catch (e) { log(`erro: ${e.message}`); }
  process.exit(0);
}
// 01/01/2027 11:02 (Kerah, goatbrain): "no gráfico de 5 min, mais volume verde que vermelho, formato de U e força para quebrar o último topo: a moeda explode".
// 11:04: "eu teria comprado no segundo candle verde, porque já vejo a possibilidade do U e o volume crescente". q = velas de 15 s. Stops de hoje (+30%, 25% do topo)
//   cedo = 2ª verde de 5 min depois do fundo, volume no ritmo da 1ª ou maior, e mais volume verde que vermelho nas últimas 6 velas; cedoLivre = sem exigir verde > vermelho
//   quebra = passa 2% do último topo (até 25%), com mais volume verde que vermelho desde o topo; hoje = a entrada que está no ar, nas mesmas moedas
//   11:09 (ela, no de 1 min): "dava para ver o U se formando e um candle forte, onde eu entraria". u1 = vela de 1 min subindo 8% ou mais, com 3x o volume normal, perto do
//   próprio pico e ainda abaixo do último topo; u1verde = o mesmo, e só com mais volume verde que vermelho nas últimas 6 velas
//   11:13 (ela): "olhar o U quando tiver uns 60-75% dele formado, é como eu normalmente vejo". A descida é metade do U, então é ter recuperado de 20% a 50% da queda.
//   u60 = isso no de 5 min, em vela verde com volume no ritmo das 3 últimas ou maior; u1m60 = a vela forte de 1 min, dentro dessa mesma faixa
export const VAR8 = ['hoje', 'cedo', 'cedoLivre', 'quebra', 'u60', 'u1', 'u1verde', 'u1m60'].map((id) => ({ id })), U5 = { jan: 24, quedaMin: 15, vol5: 1500, saida: { liga: 30, dist: 25, min: 5 } };
export function formaU(F, o = J, jan = U5.jan) { // F = velas de 5 min fechadas. Acha o último topo e o fundo depois dele
  const n = F.length; if (n < 4) return null; let it = Math.max(0, n - jan); for (let i = it; i < n; i++) if (F[i][2] >= F[it][2]) it = i; if (n - 1 - it < 2) return null;
  let ib = it + 1; for (let i = ib; i < n; i++) if (F[i][3] <= F[ib][3]) ib = i; const queda = (1 - F[ib][3] / F[it][2]) * 100; if (queda < U5.quedaMin || queda > o.quedaMax) return null;
  const soma = (L) => L.reduce((a, x) => { a[x[4] > x[1] ? 0 : 1] += x[5]; return a; }, [0, 0]); return { topo: F[it][2], fundo: F[ib][3], it, ib, queda, desdeTopo: soma(F.slice(it + 1)), ult6: soma(F.slice(-5)) };
}
const ateCair = (L, o) => { let t = 0; for (let i = 0; i < L.length; i++) { if (t > 0 && L[i][3] < t * (1 - o.quedaMax / 100)) return i; t = Math.max(t, L[i][2]); } return L.length - 1; }; // caiu mais de 60% do topo: fora de vez, como na regra dela
export function simularU(q, base = J, fim = Infinity) {
  const M = juntar(q, 5), out = {}, h = simularVol(q, base, fim, [{ id: 'durante' }], (ent, at) => sairCom(q, ent, at, U5.saida, base, fim)).durante; if (h) out.hoje = h;
  const P = new Map(); for (const k of q) { const t = Math.floor(k[0] / (5 * MIN)) * 5 * MIN; if (!P.has(t)) P.set(t, []); P.get(t).push(k); }
  const voltou = (px, u) => (px - u.fundo) / (u.topo - u.fundo); // quanto da queda já recuperou (0 a 1)
  for (const id of ['cedo', 'cedoLivre', 'quebra', 'u60']) {
    const ops = [], ate = ateCair(M, base); let livre = 0;
    for (let i = 0; i <= ate && ops.length < base.vezes; i++) {
      const V = M[i], F = M.slice(0, i); if (V[0] < livre) continue;
      const u = formaU(F, base); if (!u) continue; const G = F[i - 1], verde = G[4] > G[1]; if (id.startsWith('cedo') && (!verde || u.ib < i - 2)) continue; if (id === 'u60' && !verde && u.ib !== i - 1) continue; if (id === 'quebra' && i - 1 - u.ib < 1) continue;
      let vol = 0, r = null; for (const k of P.get(V[0]) || []) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15, px = k[4], ritmo = vol * 300 / seg; if (seg < 30 || px * 1e9 < base.mcapMin || px < M[0][1] || !(px > V[1]) || G[5] + vol < U5.vol5) continue;
        if (id === 'quebra') { if (px < u.topo * 1.02) continue; if (px > u.topo * 1.25) break; if (!(u.desdeTopo[0] + vol > u.desdeTopo[1]) || ritmo < G[5]) continue; }
        else if (id === 'u60') { const v3 = F.slice(-3).reduce((a, x) => a + x[5], 0) / 3, w = voltou(px, u); if (w < 0.2 || w > 0.5 || px < V[1] * 1.01 || ritmo < v3) continue; }
        else { if (px < G[4] * 1.01 || px >= u.topo || ritmo < G[5]) continue; if (id === 'cedo' && !(u.ult6[0] + vol > u.ult6[1])) continue; }
        r = sairCom(q, px * 1.01, k[0] + 15000, U5.saida, base, fim); break; }
      if (r) { ops.push(+r.r.toFixed(1)); livre = r.at + 5 * MIN; }
    } if (ops.length) out[id] = ops;
  }
  const A = []; for (const k of q) { const t = Math.floor(k[0] / MIN) * MIN, u = A[A.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], k[2]); u[3] = Math.min(u[3], k[3]); u[4] = k[4]; u[5] += k[5]; } else A.push([t, k[1], k[2], k[3], k[4], k[5], t + MIN]); }
  const P1 = new Map(); for (const k of q) { const t = Math.floor(k[0] / MIN) * MIN; if (!P1.has(t)) P1.set(t, []); P1.get(t).push(k); }
  for (const id of ['u1', 'u1verde', 'u1m60']) {
    const ops = [], ate = ateCair(A, base); let livre = 0;
    for (let i = 0; i <= ate && ops.length < base.vezes; i++) {
      const V = A[i], F = A.slice(0, i); if (V[0] < livre || i < 10) continue;
      const u = formaU(F, base, 60); if (!u || u.ib - u.it < 3 || i - u.ib > 15) continue; const med = F.slice(-10).map((x) => x[5]).sort((a, b) => a - b)[5]; let vol = 0, max = V[1], r = null;
      for (const k of P1.get(V[0]) || []) { vol += k[5]; max = Math.max(max, k[2]); const px = k[4]; if (px < V[1] * 1.08 || px >= u.topo || px < max * 0.95 || px * 1e9 < base.mcapMin || px < A[0][1] || vol < Math.max(300, med * 3)) continue; if (id === 'u1verde' && !(u.ult6[0] + vol > u.ult6[1])) continue; if (id === 'u1m60' && (voltou(px, u) < 0.2 || voltou(px, u) > 0.5)) continue;
        r = sairCom(q, px * 1.01, k[0] + 15000, U5.saida, base, fim); break; }
      if (r) { ops.push(+r.r.toFixed(1)); livre = r.at + MIN; }
    } if (ops.length) out[id] = ops;
  } return out;
}
// 01/01/2027 11:19 (Kerah: "a gente fica focado em moeda nova e esquece das raridades, que são essas boas"): a entrada de hoje em moedas que já valem US$ 20 mil ou mais NA HORA da
// compra, separada pela idade. Velas de 1 min, 24 h. nova = até 1 h; h1a3, h3a6, h6a24; volta = 1 h ou mais, contando a queda de 60% só das últimas 2 h (hoje quem caiu 60% sai de vez)
export const VAR9 = ['nova', 'h1a3', 'h3a6', 'h6a24', 'volta'].map((id) => ({ id })), BOA = { mcap: 20000, volH: 3000 };
export function simularBoas(c, base = J, fim = Infinity) {
  const M = c.map((x) => [...x.slice(0, 6), x[0] + MIN]), ate = ateCair(M, base), out = {}, G = { nova: [0, 60], h1a3: [60, 180], h3a6: [180, 360], h6a24: [360, 1440], volta: [60, 1440] }; if (!M.length) return out; const T0 = M[0][0];
  const E = []; for (let i = 10; i < M.length; i++) { const V = M[i], F = M.slice(Math.max(0, i - 120), i); if (V[1] * 1e9 < BOA.mcap || F.slice(-60).reduce((a, x) => a + x[5], 0) < BOA.volH) continue; const a = armar(F, base); if (!a || a === 'fora' || V[0] !== a.min * MIN) continue;
    const piso = Math.max(a.topo1 * D2.passa, M[0][1]); if (V[2] < piso || V[1] > a.topo1 * D2.corrida || V[5] < a.med) continue; E.push({ i, ent: Math.max(V[1], piso) * 1.01 }); }
  for (const [id, [de, ateMin]] of Object.entries(G)) { const ops = []; let livre = 0;
    for (const { i, ent } of E) { const V = M[i], id1 = (V[0] - T0) / MIN; if (ops.length >= base.vezes || V[0] < livre || id1 < de || id1 >= ateMin || (id !== 'volta' && i > ate)) continue; // a vela da compra conta no fechamento; o resto da conta começa no minuto seguinte
      const r = V[4] <= ent * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: V[0] } : sairCom(c, ent, V[0] + MIN, U5.saida, base, fim); ops.push(+r.r.toFixed(1)); livre = r.at + MIN; }
    if (ops.length) out[id] = ops; } return out;
}
// 01/01/2027 12:04 (Kerah, HIVE): "quantas moedas que caem assim voltam a subir e fazem +100% do último topo?" e, 12:07, "uso o Segurar porque moeda nova corrige até as fibos e continua subindo"
//   q40 a q70 = 1ª vez que caiu X% do topo (topo de US$ 10 mil ou mais): quanto o maior preço de depois ficou acima do topo, em %. r60 = caiu 60% ou mais em até 10 min
//   s15 a s70, sem = 1ª compra da regra de hoje, em Segurar com alvo de +100% e esse limite de queda da entrada. f62 e f79 = vende quando fecha abaixo dessa fibo. topo = [topo em US$ mil, maior correção antes dele]
export const VAR10 = ['q40', 'q50', 'q62', 'q70', 'r60', 's15', 's20', 's25', 's30', 's35', 's40', 's50', 's60', 's70', 'sem', 'f62', 'f79'].map((id) => ({ id }));
export function simularQueda(c, base = J) {
  const M = c.map((x) => [...x.slice(0, 6), x[0] + MIN]), out = {}; if (!M.length) return out; const maxDe = (i) => { let m = 0; for (let k = i; k < M.length; k++) if (M[k][5] >= 50) m = Math.max(m, M[k][2]); return m; };
  let t = 0, tAt = 0, corr = 0, corrTopo = 0; for (let i = 0; i < M.length; i++) { const V = M[i];
    if (t > 0) { const q = (1 - V[3] / t) * 100; corr = Math.max(corr, q); if (t * 1e9 >= 10000) for (const [id, x] of [['q40', 40], ['q50', 50], ['q62', 61.8], ['q70', 70], ['r60', 60]]) if (!out[id] && q >= x && (id !== 'r60' || V[0] - tAt <= 10 * MIN)) out[id] = [+((maxDe(i + 1) / t - 1) * 100).toFixed(1)]; }
    if (V[2] > t && V[5] >= 50) { t = V[2]; tAt = V[0]; corrTopo = corr; } }
  out.topo = [Math.round(t * 1e6), Math.round(corrTopo)];
  const ate = ateCair(M, base); let e = null; for (let i = 2; i < M.length && i <= ate && M[i][0] - M[0][0] < 6 * 60 * MIN; i++) { const V = M[i], F = M.slice(Math.max(0, i - 120), i); if (V[1] * 1e9 < base.mcapMin || F.slice(-5).reduce((a, x) => a + x[5], 0) < base.vol5) continue;
    const a = armar(F, base); if (!a || a === 'fora' || V[0] !== a.min * MIN) continue; const piso = Math.max(a.topo1 * D2.passa, M[0][1]); if (V[2] < piso || V[1] > a.topo1 * D2.corrida || V[5] < a.med) continue; e = { i, ent: Math.max(V[1], piso) * 1.01 }; break; }
  if (!e) return out; const { i, ent } = e, r = (p) => +Math.max(-100, (p / ent - 1) * 100 - base.custo).toFixed(1), D = M.slice(i), ult = D[D.length - 1][4] * (1 - base.deslize / 100);
  for (const [id, x] of [['s15', 15], ['s20', 20], ['s25', 25], ['s30', 30], ['s35', 35], ['s40', 40], ['s50', 50], ['s60', 60], ['s70', 70], ['sem', 200]]) { const L = ent * (1 - x / 100); let v = null; for (let k = 0; k < D.length && v == null; k++) { const V = D[k]; if (k === 0) { if (V[4] <= L) v = L * (1 - base.deslize / 100); continue; } if (V[3] <= L) v = Math.min(L, V[1]) * (1 - base.deslize / 100); else if (V[2] >= ent * 2) v = ent * 2; } out[id] = [r(v ?? ult)]; } // na mesma vela, a queda conta antes da alta
  for (const [id, x] of [['f62', 0.618], ['f79', 0.786]]) { let v = null, top = Math.max(...M.slice(0, i + 1).map((y) => y[2])), chao = Math.min(...M.slice(0, i + 1).map((y) => y[3])); for (let k = 1; k < D.length && v == null; k++) { const V = D[k]; if (V[2] >= ent * 2) v = ent * 2; else if (V[4] < top - (top - chao) * x) v = V[4] * (1 - base.deslize / 100); top = Math.max(top, V[2]); } out[id] = [r(v ?? ult)]; }
  return out;
}
// 01/01/2027 12:12 (Kerah): "moeda com menos de 10 min de vida, ativar sozinho um limite mais folgado até +50% e aí ficar com o stop móvel?" Entradas e recompras de hoje, velas de 15 s, 6 h
// hoje = -15% e stop móvel a partir de +30%; g20 a g50 = só na compra com menos de 10 min de vida, limite de -20 a -50% e stop móvel a partir de +50% (25% do topo). n* = só essas compras novas, a 1ª de cada moeda
const FOLGA = { hoje: 15, g20: 20, g25: 25, g30: 30, g35: 35, g40: 40, g50: 50 }; export const VAR11 = [...Object.keys(FOLGA), ...Object.keys(FOLGA).map((k) => `n${k}`)].map((id) => ({ id }));
export function simularFolga(q, base = J, fim = Infinity) {
  const out = {}; if (!q.length) return out; for (const [id, stop] of Object.entries(FOLGA)) { let nova = null; const nv = (at) => at - q[0][0] < 10 * MIN;
    const h = simularVol(q, base, fim, [{ id: 'durante' }], (ent, at) => { const r = id === 'hoje' || !nv(at) ? sairCom(q, ent, at, U5.saida, base, fim) : sairCom(q, ent, at, { ...U5.saida, liga: 50 }, { ...base, stop }, fim); if (nv(at) && nova == null) nova = +r.r.toFixed(1); return r; }).durante;
    if (h) out[id] = h; if (nova != null) out[`n${id}`] = [nova]; } return out;
}
// 01/01/2027 12:40 (Kerah): "a ideia é comprar ali na fibo de 60 se ela reagir mesmo". A regra de hoje, exigindo uma queda maior do topo antes das 2 verdes (hoje é 15%)
export const VAR12 = [15, 20, 25, 30, 35, 40, 50].map((x) => ({ id: `q${x}`, x }));
export function simularFundo(q, base = J, fim = Infinity) {
  const out = {}; for (const { id, x } of VAR12) { const v = simularVol(q, { ...base, quedaMin: x, info: id === 'q15' }, fim, [{ id: 'durante' }], (ent, at) => sairCom(q, ent, at, U5.saida, base, fim)); if (v.durante) { out[id] = v.durante; if (v.duranteInfo) out.info = v.duranteInfo.map((i) => i?.[0] ?? null); } } return out;
}
// 01/01/2027 15:19 (Kerah, Paradigm): "ficar de olho em uma reentrada rápida caso tenha saído e ela voltou a ter força de subida, ainda estando ali nas zonas".
// Depois de vender no stop de -15%, espera até 10 min (a partir de 30 s da venda) por um sinal nas velas de 15 s. Zona = até 25% acima da 1ª entrada, acima do nascimento e a menos de 60% do topo.
//   entrada = fechou acima do preço da 1ª entrada, com o minuto negociando no ritmo dos 3 de antes ou mais; entrada5 = o mesmo, só nos 5 min seguintes; entradaF = o mesmo, com o dobro do ritmo
//   sobe15 = subiu 15% do fundo depois da venda, com 2 velas verdes seguidas; sobe15F = com o dobro do ritmo; sobe15T = também depois de sair no stop móvel
// Máximo de 3 compras por moeda, contando as rápidas. n* = só a compra rápida
const RAPIDA = { entrada: { min: 10, f: 1 }, entrada5: { min: 5, f: 1 }, entradaF: { min: 10, f: 2 }, sobe15: { min: 10, f: 1, sobe: 15 }, sobe15F: { min: 10, f: 2, sobe: 15 }, sobe15T: { min: 10, f: 1, sobe: 15, todas: true } };
// 15:21 (Kerah, LM: US$ 2 no começo, em Só manual, +233%): "podemos começar a operar com 2 dólares nessas novas; segurei até passar de 100% porque as correções do início bateriam no stop".
// Sem recompra, uma por moeda. r* = a entrada de hoje em moeda com menos de 10 min; c* = entra cedo, entre 1 e 5 min de vida, em vela de 15 s verde, com US$ 1.000 no último minuto e acima do nascimento.
// 15 = a saída de hoje; 30, 50 e sem = limite de -30%, -50% ou nenhum até +100%, e aí vende metade e liga o stop móvel de 25%; 100sem = sem limite e vende tudo em +100%
const SEGURA = { 15: null, 30: 30, 50: 50, sem: 100, '100sem': 100 }; const IDS = Object.keys(SEGURA).flatMap((k) => [`r${k}`, `c${k}`]);
export const VAR13 = ['hoje', ...Object.keys(RAPIDA), ...Object.keys(RAPIDA).map((k) => `n${k}`), ...IDS].map((id) => ({ id }));
export function simularSegura(q, base = J, fim = Infinity) {
  const out = {}; if (!q.length) return out; const T0 = q[0][0], E = {}; simularVol(q, { ...base, vezes: 1 }, fim, [{ id: 'durante' }], (ent, at) => { if (at - T0 < 10 * MIN) E.r = [ent, at]; return { r: 0, at }; });
  for (let i = 1; i < q.length; i++) { const k = q[i], t = k[0] + 15000, id = t - T0; if (id < MIN) continue; if (id > 5 * MIN) break; if (k[4] > k[1] && k[4] >= Math.max(q[0][1], base.mcapMin / 1e9) && q.reduce((a, x) => a + (x[0] >= t - MIN && x[0] < t ? x[5] : 0), 0) >= 1000) { E.c = [k[4] * 1.01, t]; break; } }
  for (const [e, [ent, at]] of Object.entries(E)) for (const [k, stop] of Object.entries(SEGURA)) { const r = stop == null ? sairCom(q, ent, at, U5.saida, base, fim) : k === '100sem' ? sair(q, ent, at, 'm100', { ...base, stop }, fim) : sairCom(q, ent, at, { liga: 100, dist: 25, min: 5 }, { ...base, stop }, fim); out[`${e}${k}`] = [+r.r.toFixed(1)]; }
  return out;
}
export function acharVolta(q, ent, desde, R, base = J) {
  let fundo = Infinity; for (let i = 1; i < q.length; i++) { const k = q[i]; if (k[0] < desde) { continue; } if (k[0] >= desde + R.min * MIN) return null;
    fundo = Math.min(fundo, k[3]); const px = k[4], topo = Math.max(...q.slice(0, i + 1).map((x) => x[2])); if (px < topo * (1 - base.quedaMax / 100) || px > ent * D2.corrida || px < Math.max(q[0][1], base.mcapMin / 1e9)) continue;
    const t = k[0] + 15000, s = (de, ate) => q.reduce((a, x) => a + (x[0] >= t - de && x[0] < t - ate ? x[5] : 0), 0), agora = s(MIN, 0), antes = s(4 * MIN, MIN) / 3; if (agora < antes * R.f || agora * 5 < base.vol5) continue;
    if (R.sobe ? px >= fundo * (1 + R.sobe / 100) && px > k[1] && q[i - 1][4] > q[i - 1][1] : px > ent && px > k[1]) return { px, at: t }; }
  return null;
}
export function simularRapida(q, base = J, fim = Infinity) {
  const out = simularSegura(q, base, fim); if (!q.length) return out; const sai = (ent, at) => sairCom(q, ent, at, U5.saida, base, fim), h = simularVol(q, base, fim, [{ id: 'durante' }], sai).durante; if (!h) return out; out.hoje = h;
  for (const [id, R] of Object.entries(RAPIDA)) { let n = 0; const X = [];
    const v = simularVol(q, base, fim, [{ id: 'durante' }], (ent, at) => { if (n >= base.vezes) return { r: NaN, at: Infinity }; n++; let r = sai(ent, at); const um = r.r, p0 = ent / 1.01;
      while (n < base.vezes && (r.por === 'stop' || (R.todas && r.por === 'stop móvel'))) { const g = acharVolta(q, p0, r.at + 30000, R, base); if (!g) break; n++; r = sai(g.px * 1.01, g.at); X.push(+r.r.toFixed(1)); } return { r: um, at: r.at }; }).durante || [];
    out[id] = [...v.filter(Number.isFinite), ...X]; if (X.length) out[`n${id}`] = X; }
  return out;
}
// 01/01/2027 18:00 (Kerah, Hemmy: vendeu com -18%, armou de novo às 17:40, passou do topo só por um instante, e no minuto seguinte subiu sem ele): a compra vale só no minuto da 2ª verde.
// jN = a compra fica armada por N minutos depois da 1ª verde, desde que não perca o fundo dela; pNN = aceita 1ª verde com pavio de cima até NN%; rN = N minutos só na reentrada (1ª compra como hoje)
export const JAN = { j1p30: [1, 30], j2p30: [2, 30], j3p30: [3, 30], j5p30: [5, 30], j1p40: [1, 40], j1p99: [1, 101], j3p40: [3, 40], r2p30: [2, 30, 1], r3p30: [3, 30, 1], r5p30: [5, 30, 1], r3p40: [3, 40, 1] }; export const VAR14 = Object.keys(JAN).map((id) => ({ id }));
export function simularJanela(q, base = J, fim = Infinity) {
  const out = {}; if (!q.length) return out; const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; u[7].push(x); } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN, [x]]); }
  const A = M.map((_, i) => (i ? armar(M.slice(0, i), base) : null)); // igual para todas as versões
  for (const [id, [jan, pav, so]] of Object.entries(JAN)) { const ops = []; let livre = 0, arm = null;
    for (let i = 1; i < M.length && ops.length < base.vezes; i++) { const V = M[i], a = A[i]; if (a === 'fora') break; if (V[0] < livre) { arm = null; continue; } const W = so && !ops.length ? 1 : jan, P = so && !ops.length ? 30 : pav;
      if (a && V[0] === a.min * MIN) { const g = M[i - 1], h = g[2] - g[3], p = h > 0 ? (g[2] - Math.max(g[1], g[4])) / h * 100 : 0; if (p < P) arm = { a, ate: V[0] + (W - 1) * MIN, chao: g[3] }; }
      if (!arm || V[0] > arm.ate) { arm = null; continue; } const piso = Math.max(arm.a.topo1 * D2.passa, arm.a.nasc, base.mcapMin / 1e9), teto = arm.a.topo1 * D2.corrida; let vol = 0, r = null;
      for (const k of V[7]) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) { if (k[3] < arm.chao) { arm = null; break; } continue; } const ent = Math.max(k[1], piso); if (ent > teto) { arm = null; break; } if (vol * 60 / seg < arm.a.med) continue;
        r = k[4] <= ent * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: k[0] + 15000 } : sairCom(q, ent * 1.01, k[0] + 15000, U5.saida, base, fim); break; }
      if (r) { ops.push(+r.r.toFixed(1)); livre = r.at + MIN; arm = null; } } if (ops.length) out[id] = ops; }
  return out;
}
// 01/01/2027 19:15 (Kerah: "muitos stops seguidos, precisa ser revisto"): a entrada de hoje com os stops de hoje, guardando de cada compra o valor de mercado, a idade, a queda, o dinheiro no minuto, a vez e quanto acima da 1ª verde
export const simularCortes = (q, base = J, fim = Infinity) => simularVol(q, { ...base, info: true }, fim, [{ id: 'durante' }], (ent, at) => sairCom(q, ent, at, U5.saida, base, fim));
// 01/01/2027 21:00 (Kerah, WAR: "olhar sempre o candle formado, o pavio é pra ver junto com o volume se a tendência tá pra mudar"). A queda de 60% pelo pavio (pav) ou pelo corpo, e a 1ª verde com pavio de cima
// de 30% ou mais: barra sempre (30), nunca (0), só se o volume dela foi igual ou maior que a média das 3 velas antes (alto) ou só se foi menor (baixo)
export const QUEDA16 = { pav30: [0, 30], corpo30: [1, 30], corpo0: [1, 0], corpoAlto: [1, 'alto'], corpoBaixo: [1, 'baixo'], pavAlto: [0, 'alto'], pavBaixo: [0, 'baixo'] }; export const VAR16 = [...Object.keys(QUEDA16), 'duas', 'duasFortes'].map((id) => ({ id }));
// 21:07 (Kerah): vela indecisa (só um tracinho, pavio dos dois lados) não confirma nada. duas = 2 verdes JÁ FORMADAS depois da vermelha, compra na abertura da seguinte. duasFortes = as duas com corpo (50% ou mais da altura),
// a 2ª fechando acima da metade do corpo da vermelha e com volume igual ou maior que a média das 3 antes. Retrato: [corpo da 1ª %, corpo da 2ª %, quanto recuperou da vermelha %, volume da 2ª / média de 3, volume da 2ª / 1ª, queda da vermelha %, pavio de cima da 2ª %, pavio de baixo da 2ª %, idade, valor de mercado]
export function duasVerdes(M, i, base = J) { if (i < 4) return null; const s = sinal(M.slice(0, i), { ...base, porCorpo: true, verdes: 2, volLivre: true, vol5: 0 }); if (!s || s === 'fora') return s; const [r, a, b] = M.slice(i - 3, i), h = (x) => x[2] - x[3] || 1e-18, c = (x) => Math.round((x[4] - x[1]) / h(x) * 100), m = (M[i - 4][5] + r[5] + a[5]) / 3, rec = Math.round((b[4] - r[4]) / (r[1] - r[4]) * 100), v = m > 0 ? +(b[5] / m).toFixed(2) : 0;
  return { forte: c(a) >= 50 && c(b) >= 50 && rec >= 50 && v >= 1, ret: [c(a), c(b), rec, v, a[5] > 0 ? +(b[5] / a[5]).toFixed(2) : null, Math.round((1 - r[4] / r[1]) * 100), Math.round((b[2] - b[4]) / h(b) * 100), Math.round((b[1] - b[3]) / h(b) * 100), Math.round((M[i][0] - M[0][0]) / MIN)] }; }
export const pavioVolume = (M, i) => { const g = M[i], h = g[2] - g[3], p = h > 0 ? (g[2] - Math.max(g[1], g[4])) / h * 100 : 0, A = M.slice(Math.max(0, i - 3), i), m = A.length ? A.reduce((s, x) => s + x[5], 0) / A.length : 0; return { p, alto: m > 0 && g[5] >= m }; };
// 21:03 (Kerah): "se tiver muitos candles com recuo em cima, não tá tendo força; olho o volume e espero melhorar os dois. Embaixo, a venda tá perdendo pra compra". Retrato na hora da compra, para achar o corte:
// [pavio de cima da 1ª verde %, velas com pavio de cima de 30%+ nas últimas 3 e 5, pavio de baixo da 1ª verde %, velas com pavio de baixo de 30%+ nas últimas 3 e 5, volume da 1ª verde / média das 3 antes, volume das últimas 3 / das 3 antes, 
// queda do corpo da vermelha anterior em %, quanto do corpo dela a 1ª verde recuperou em %, vermelhas seguidas antes, tamanho da vermelha / média dos corpos das 5 antes (21:04: "candle vermelho super gordinho sem a confirmação dos verdes"), idade, segundo, valor de mercado]
export function retratoPavios(M, i) { const P = (g) => { const h = g[2] - g[3]; return h > 0 ? [(g[2] - Math.max(g[1], g[4])) / h * 100, (Math.min(g[1], g[4]) - g[3]) / h * 100] : [0, 0]; }, U = (n) => M.slice(Math.max(0, i - n + 1), i + 1).map(P), c = (n, k) => U(n).filter((x) => x[k] >= 30).length, m = (a, b) => { const L = M.slice(Math.max(0, a), Math.max(0, b)); return L.length ? L.reduce((s, x) => s + x[5], 0) / L.length : 0; }, f = (a, b) => (b > 0 ? +(a / b).toFixed(2) : null), e = P(M[i]), R = M[i - 1], corpo = (x) => Math.abs(x[4] - x[1]), A5 = M.slice(Math.max(0, i - 6), Math.max(0, i - 1)); let nv = 0; for (let j = i - 1; j >= 0 && M[j][4] < M[j][1]; j--) nv++;
  const verm = R && R[4] < R[1] ? [Math.round((1 - R[4] / R[1]) * 100), Math.round((M[i][4] - R[4]) / (R[1] - R[4]) * 100), nv, A5.length ? f(corpo(R), A5.reduce((s, x) => s + corpo(x), 0) / A5.length) : null] : [0, null, 0, null];
  return [Math.round(e[0]), c(3, 0), c(5, 0), Math.round(e[1]), c(3, 1), c(5, 1), f(M[i][5], m(i - 3, i)), f(m(i - 2, i + 1), m(i - 5, i - 2)), ...verm]; }
export function simularPavio(q, base = J, fim = Infinity) {
  const out = {}; if (!q.length) return out; const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; u[7].push(x); } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN, [x]]); }
  const A = [false, true].map((porCorpo) => M.map((_, i) => (i ? armar(M.slice(0, i), { ...base, porCorpo }) : null)));
  for (const [id, [corpo, pv]] of Object.entries(QUEDA16)) { const ops = [], inf = []; let livre = 0;
    for (let i = 1; i < M.length && ops.length < base.vezes; i++) { const V = M[i], a = A[corpo][i]; let x = null; if (a === 'fora') break; if (!a || V[0] < livre || V[0] !== a.min * MIN) continue; const w = pavioVolume(M, i - 1); if (w.p >= 30 && (pv === 30 || (pv === 'alto' && w.alto) || (pv === 'baixo' && !w.alto))) continue;
      const piso = Math.max(a.topo1 * D2.passa, a.nasc, base.mcapMin / 1e9), teto = a.topo1 * D2.corrida; let vol = 0, r = null; for (const k of V[7]) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; const ent = Math.max(k[1], piso); if (ent > teto) break; if (vol * 60 / seg < a.med) continue; x = [seg, Math.round(ent * 1e9)];
        r = k[4] <= ent * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: k[0] + 15000 } : sairCom(q, ent * 1.01, k[0] + 15000, U5.saida, base, fim); break; }
      if (r) { ops.push(+r.r.toFixed(1)); if (id === 'corpo0') inf.push([...retratoPavios(M, i - 1), Math.round((V[0] - q[0][0]) / MIN), ...x]); livre = r.at + MIN; } } if (ops.length) { out[id] = ops; if (inf.length) out.retrato = inf; } }
  for (const id of ['duas', 'duasFortes']) { const ops = [], inf = []; let livre = 0; for (let i = 4; i < M.length && ops.length < base.vezes; i++) { const V = M[i]; if (V[0] !== M[i - 1][6]) continue; const s = duasVerdes(M, i, base); if (s === 'fora') break; if (!s || V[0] < livre || (id === 'duasFortes' && !s.forte)) continue; const k = V[7][0], ent = k[1]; if (ent < Math.max(M[0][1], base.mcapMin / 1e9)) continue;
    const r = k[4] <= ent * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: k[0] + 15000 } : sairCom(q, ent * 1.01, k[0] + 15000, U5.saida, base, fim); ops.push(+r.r.toFixed(1)); inf.push([...s.ret, Math.round(ent * 1e9)]); livre = r.at + MIN; } if (ops.length) { out[id] = ops; if (id === 'duas') out.retratoDuas = inf; } }
  return out;
}
// 02/01/2027 00:14 (Kerah, Bloodchain: caiu 60,9% com 4 min de vida, foi descartada para sempre e 3 min depois estava no topo de novo). O teste 7 deixava voltar qualquer uma (+0,5% por compra); aqui só volta quem FECHOU uma vela
// de novo em 50, 70 ou 90% do topo antigo. Depois disso a conta recomeça do fundo. Cada volta guarda só as compras feitas depois do descarte; 'hoje' é a regra no ar (corpo, pavio com volume), para comparar
export const VAR17 = ['hoje', 'volta50', 'volta70', 'volta90'].map((id) => ({ id }));
export function simularRecupera(q, base = J, fim = Infinity) {
  const out = {}; if (!q.length) return out; const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; u[7].push(x); } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN, [x]]); }
  const o = { ...base, porCorpo: true };
  for (const { id } of VAR17) { const ops = [], pc = Number(id.match(/\d+$/)?.[0] || 0) / 100; let livre = 0, ini = 0, fora = false, topo = 0, fundo = 0;
    for (let i = 1; i < M.length && ops.length < base.vezes; i++) { const V = M[i], u = M[i - 1];
      if (fora) { if (u[4] < M[fundo][4]) fundo = i - 1; if (u[4] >= topo * pc && i - 1 > fundo) { fora = false; ini = fundo; } else continue; }
      const b = M[ini], g = ini ? [[b[0], b[4], b[4], b[4], b[4], b[5], b[6]], ...M.slice(ini + 1, i)] : M.slice(0, i), a = armar(g, o);
      if (a === 'fora') { if (!pc) break; fora = true; topo = Math.max(...g.map((x) => Math.max(x[1], x[4]))); fundo = i - 1; continue; }
      if ((pc && !ini) || !a || V[0] < livre || V[0] !== a.min * MIN) continue; const w = pavioVolume(M, i - 1); if (w.p >= 30 && w.alto) continue;
      const piso = Math.max(a.topo1 * D2.passa, M[0][1], base.mcapMin / 1e9), teto = a.topo1 * D2.corrida; let vol = 0, r = null; for (const k of V[7]) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; const ent = Math.max(k[1], piso); if (ent > teto) break; if (vol * 60 / seg < a.med) continue;
        r = k[4] <= ent * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: k[0] + 15000 } : sairCom(q, ent * 1.01, k[0] + 15000, U5.saida, base, fim); break; }
      if (r) { ops.push(+r.r.toFixed(1)); livre = r.at + MIN; } } if (ops.length) out[id] = ops; }
  return out;
}
// 02/01/2027 00:44 (Kerah: "barrar por ter corrido 30% não é muito? esse movimento é normal e rápido em moeda nova"): o limite de 25% acima do topo da 1ª verde contra 40, 60 e 100%.
// fx40, fx60 e fx100 = só as compras feitas ACIMA dos 25% (as que hoje se perdem), com cada limite
export const VAR18 = ['l25', 'l40', 'l60', 'l100', 'fx40', 'fx60', 'fx100'].map((id) => ({ id }));
export function simularLimite(q, base = J, fim = Infinity) {
  const out = {}; if (!q.length) return out; const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; u[7].push(x); } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN, [x]]); }
  const A = M.map((_, i) => (i ? armar(M.slice(0, i), { ...base, porCorpo: true }) : null));
  for (const pc of [25, 40, 60, 100]) { const ops = [], fx = []; let livre = 0;
    for (let i = 1; i < M.length && ops.length < base.vezes; i++) { const V = M[i], a = A[i]; if (a === 'fora') break; if (!a || V[0] < livre || V[0] !== a.min * MIN) continue; const w = pavioVolume(M, i - 1); if (w.p >= 30 && w.alto) continue;
      const piso = Math.max(a.topo1 * D2.passa, a.nasc, base.mcapMin / 1e9); let vol = 0, r = null, e = 0; for (const k of V[7]) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; e = Math.max(k[1], piso); if (e > a.topo1 * (1 + pc / 100)) break; if (vol * 60 / seg < a.med) continue;
        r = k[4] <= e * (1 - base.stop / 100) ? { r: -base.stop - base.deslize - base.custo, at: k[0] + 15000 } : sairCom(q, e * 1.01, k[0] + 15000, U5.saida, base, fim); break; }
      if (r) { const v = +r.r.toFixed(1); ops.push(v); if (e > a.topo1 * D2.corrida) fx.push(v); livre = r.at + MIN; } } if (ops.length) out[`l${pc}`] = ops; if (fx.length) out[`fx${pc}`] = fx; }
  return out;
}
// 02/01/2027 06:53 (Kerah, Sirraz: "mais um padrão para o robô evitar e vender até antes do stop é essa sequência de candles de venda... puxa pelo histórico um número base"). Velas de 1 min.
// Vermelhas seguidas: verde minúscula no meio (corpo de até 1/4 da média das vermelhas) não quebra a sequência; vela parada também não.
// sN = vende quando fecha a Nª vermelha seguida depois da compra (se o stop ou o stop móvel não vendeu antes). eN = resultado de hoje, separado pelas vermelhas seguidas logo antes da 1ª verde da entrada (e6 = 6 ou mais).
// boa / comum = não é resultado: é a MAIOR sequência de vermelhas na 1ª hora, até o topo, de quem multiplicou por 5 ou mais (boa) e dos outros (comum)
export const VAR19 = ['hoje', 's3', 's4', 's5', 's6', 's7', 's8', 'e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'boa', 'comum'].map((id) => ({ id }));
export function sequencias(M) { // M = [abre hora, abertura, alta, baixa, fechamento]. Devolve, para cada vela, quantas vermelhas seguidas há até ela
  const R = []; let n = 0, soma = 0; for (const k of M) { const c = k[4] - k[1]; if (c < 0) { n++; soma -= c; } else if (c > 0 && !(n >= 2 && c <= soma / n / 4)) { n = 0; soma = 0; } R.push(n); } return R;
}
export function simularVermelhas(q, base = J, fim = Infinity) {
  const out = {}; if (!q.length) return out; const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; u[7].push(x); } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN, [x]]); }
  const H = M.filter((k) => k[0] - M[0][0] < 60 * MIN), SH = sequencias(H); let it = 0; for (let i = 1; i < H.length; i++) if (H[i][2] >= H[it][2]) it = i; out[H[it][2] >= M[0][4] * 5 ? 'boa' : 'comum'] = [Math.max(0, ...SH.slice(0, it + 1))];
  const S = sequencias(M), A = M.map((_, i) => (i ? armar(M.slice(0, i), { ...base, porCorpo: true }) : null));
  for (const N of [0, 3, 4, 5, 6, 7, 8]) { const ops = []; let livre = 0;
    for (let i = 1; i < M.length && ops.length < base.vezes; i++) { const V = M[i], a = A[i]; if (a === 'fora') break; if (!a || V[0] < livre || V[0] !== a.min * MIN) continue; const w = pavioVolume(M, i - 1); if (w.p > 60 || (w.p >= 30 && w.alto)) continue;
      const piso = Math.max(a.topo1 * D2.passa, a.nasc, base.mcapMin / 1e9); let vol = 0, r = null; for (const k of V[7]) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; const e = Math.max(k[1], piso); if (e > a.topo1 * D2.corrida) break; if (vol * 60 / seg < a.med) continue;
        const ent = e * 1.01, at = k[0] + 15000; if (k[4] <= e * (1 - base.stop / 100)) { r = { r: -base.stop - base.deslize - base.custo, at }; break; }
        r = sairCom(q, ent, at, U5.saida, base, fim); if (N) { const D = sequencias(M.slice(i + 1)), j = D.findIndex((x) => x >= N); if (j >= 0) { const z = M[i + 1 + j], sai = z[6]; if (sai < r.at) { const y = sairCom(q.filter((x) => x[0] < sai), ent, at, U5.saida, base, sai); r = { r: y.r - base.deslize, at: sai }; } } }
        break; }
      if (r) { const v = +r.r.toFixed(1); ops.push(v); livre = r.at + MIN; if (!N) { const c = i - 2 >= 0 ? S[i - 2] : 0; (out[`e${Math.min(6, Math.max(1, c))}`] ||= []).push(v); } } }
    if (ops.length) out[N ? `s${N}` : 'hoje'] = ops; }
  return out;
}
// 02/01/2027 07:16 (Kerah: "qual a média de tempo para uma moeda ruim morrer, e se nas boas entrando depois desse tempo ainda teríamos lucro"). Velas de 1 min desde o nascimento, 6 h.
// alto = maior valor de mercado em US$ mil; pico = minuto do topo; morte = minuto em que ficou de vez abaixo de 20% do topo (ou parou de negociar por 30 min); nada se não morreu em 6 h.
// tN = entra no fechamento do minuto N, se a moeda está viva (negociou nos últimos 3 min, US$ 5 mil ou mais, até 60% abaixo do topo pelo corpo): [resultado com a saída de hoje, quanto subiu no máximo depois]. xN = viva no minuto N (1) ou não (0)
const TEMPOS = [3, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180]; export const VAR20 = ['alto', 'pico', 'morte', ...TEMPOS.flatMap((t) => [`t${t}`, `x${t}`])].map((id) => ({ id }));
export function simularTempo(q, base = J, fim = Infinity) {
  const out = {}; if (q.length < 2) return out; const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; } else M.push([t, x[1], x[2], x[3], x[4]]); }
  const n0 = M[0][0], mi = (t) => Math.round((t - n0) / MIN), alto = (k) => Math.max(k[1], k[4]); let it = 0; for (let i = 1; i < M.length; i++) if (alto(M[i]) > alto(M[it])) it = i; const topo = alto(M[it]); out.alto = [+(topo * 1e6).toFixed(1)]; out.pico = [mi(M[it][0])];
  let im = M.length; while (im > it + 1 && M[im - 1][4] <= topo * 0.2) im--; const ult = M[M.length - 1]; if (im < M.length) out.morte = [mi(M[im][0])]; else if (fim - ult[0] > 30 * MIN) out.morte = [mi(ult[0])];
  for (const T of TEMPOS) { const at = n0 + T * MIN, A = M.filter((k) => k[0] < at); if (at > fim || !A.length) continue; const u = A[A.length - 1], tp = Math.max(...A.map(alto)), viva = at - u[0] <= 4 * MIN && u[4] * 1e9 >= base.mcapMin && u[4] >= tp * 0.4; out[`x${T}`] = [viva ? 1 : 0]; if (!viva) continue;
    const ent = u[4] * 1.01, D = q.filter((x) => x[0] >= at), r = sairCom(q, ent, at, U5.saida, base, fim), mx = D.length ? (Math.max(...D.map((x) => x[2])) / ent - 1) * 100 : 0; out[`t${T}`] = [+r.r.toFixed(1), Math.round(mx)]; }
  return out;
}
// 02/01/2027 07:29 (Kerah: "analise nas boas se o stop de -15 está sendo prejudicial e se devemos afrouxar"; "numa moeda boa a gente demora muito para voltar depois de um stop"). Junto com o VAR20 (tempo de vida).
// aTsS = entra no minuto T (moeda viva) com stop S. kIsS = entrada dela (2ª verde) por idade I (0 = até 20 min, 20 = de 20 a 60, 60 = mais de 60) com stop S; cada compra sozinha, sem reentrada, para comparar as mesmas entradas.
// rN = volta depois do stop de -15%: na 1ª verde que FECHA com volume igual ou acima da média das 3 velas antes, em até 30 min (r15 e r30 = com stop de 15 ou 30 na volta); rh = a reentrada de hoje (queda, verde, passa do topo dela), nos mesmos 30 min.
// rt = minutos entre o stop e a volta nova; rs = quanto a moeda subiu no máximo, em 1 h, depois do stop (o que se perde não voltando)
const TS = [3, 10, 20, 30, 45, 60, 90], STOPS = [15, 20, 25, 30, 40, 50], FXI = [0, 20, 60];
export const VAR21 = [...VAR20, ...['r15', 'r30', 'rh', 'rt', 'rs'].map((id) => ({ id })), ...TS.flatMap((t) => STOPS.map((x) => ({ id: `a${t}s${x}` }))), ...FXI.flatMap((i) => STOPS.map((x) => ({ id: `k${i}s${x}` })))];
export function simularFolgaVolta(q, base = J, fim = Infinity) {
  const out = simularTempo(q, base, fim); if (q.length < 2) return out; const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; u[7].push(x); } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN, [x]]); }
  const n0 = M[0][0], poe = (id, v) => (out[id] ||= []).push(+v.toFixed(1)), sai = (e, at, S) => sairCom(q, e * 1.01, at, U5.saida, { ...base, stop: S }, fim);
  for (const T of TS) { if (!out[`t${T}`]) continue; const at = n0 + T * MIN, u = M.filter((k) => k[0] < at).at(-1); for (const S of STOPS) poe(`a${T}s${S}`, sai(u[4], at, S).r); }
  const entra = (i) => { const V = M[i], a = armar(M.slice(0, i), { ...base, porCorpo: true }); if (!a || a === 'fora' || V[0] !== a.min * MIN) return a === 'fora' ? 'fora' : null; const w = pavioVolume(M, i - 1); if (w.p > 60 || (w.p >= 30 && w.alto)) return null;
    const piso = Math.max(a.topo1 * D2.passa, a.nasc, base.mcapMin / 1e9); let vol = 0; for (const k of V[7]) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; const e = Math.max(k[1], piso); if (e > a.topo1 * D2.corrida) return null; if (vol * 60 / seg < a.med) continue; return { e, at: k[0] + 15000 }; } return null; };
  let livre = 0, n = 0; for (let i = 1; i < M.length && n < base.vezes; i++) { if (M[i][0] < livre) continue; const x = entra(i); if (x === 'fora') break; if (!x) continue; n++; const id = (M[i][0] - n0) / MIN, I = id < 20 ? 0 : id < 60 ? 20 : 60; for (const S of STOPS) poe(`k${I}s${S}`, sai(x.e, x.at, S).r);
    const r = sai(x.e, x.at, 15); livre = r.at + MIN; if (r.por !== 'stop') continue; const d = M.findIndex((k) => k[0] > r.at), px = x.e * 0.85, D = q.filter((k) => k[0] > r.at && k[0] <= r.at + 60 * MIN); if (D.length) poe('rs', (Math.max(...D.map((k) => k[2])) / px - 1) * 100); if (d < 0) continue;
    for (let j = d; j < M.length && M[j][0] <= r.at + 30 * MIN; j++) { const k = M[j], m3 = M.slice(Math.max(0, j - 3), j), topo = Math.max(...M.slice(0, j + 1).map((z) => Math.max(z[1], z[4]))); if (k[4] * 1e9 < base.mcapMin || k[4] < topo * 0.4) break; if (!(k[4] > k[1]) || k[5] < m3.reduce((z, y) => z + y[5], 0) / (m3.length || 1)) continue; poe('r15', sai(k[4], k[6], 15).r); poe('r30', sai(k[4], k[6], 30).r); poe('rt', (k[6] - r.at) / MIN); break; }
    for (let j = d; j < M.length && M[j][0] <= r.at + 30 * MIN; j++) { const y = entra(j); if (y === 'fora') break; if (y) { poe('rh', sai(y.e, y.at, 15).r); break; } } }
  return out;
}
// 02/01/2027 07:36 (Kerah: "entrar no segundo candle verde sem ele estar fechado tem sido bom ou ruim? olhando volume e as novas regras; simule com moedas que entramos e que não entramos"). Com as regras de hoje (pavio de 60%, 5 vermelhas, até 40% acima da 1ª).
// aberta = como está no ar; fecha = espera a 2ª fechar verde e acima do topo da 1ª; fechaVol = o mesmo, e com volume igual ou acima da média das 3 velas antes; pa e pf = só as oportunidades em que as DUAS compram, para comparar par a par.
// E.reais = quantas moedas do começo da lista são compras de verdade do perfil Kerah (jeito.json); o resto é do arquivo, sem as compradas
export const VAR22 = ['aberta', 'fecha', 'fechaVol', 'pa', 'pf'].map((id) => ({ id }));
export function simularAberta(q, base = J, fim = Infinity) {
  const out = {}; if (q.length < 2) return out; const M = []; for (const x of q) { const t = Math.floor(x[0] / MIN) * MIN, u = M[M.length - 1]; if (u && u[0] === t) { u[2] = Math.max(u[2], x[2]); u[3] = Math.min(u[3], x[3]); u[4] = x[4]; u[5] += x[5]; u[7].push(x); } else M.push([t, x[1], x[2], x[3], x[4], x[5], t + MIN, [x]]); }
  const S = sequencias(M), A = M.map((_, i) => (i ? armar(M.slice(0, i), { ...base, porCorpo: true }) : null)), sai = (e, at) => sairCom(q, e * 1.01, at, U5.saida, base, fim);
  const ver = (i) => { const V = M[i], a = A[i]; if (!a || a === 'fora' || V[0] !== a.min * MIN) return null; const w = pavioVolume(M, i - 1); if (w.p > 60 || (w.p >= 30 && w.alto) || (i >= 2 && S[i - 2] >= 5)) return null; const piso = Math.max(a.topo1 * D2.passa, a.nasc, base.mcapMin / 1e9), teto = a.topo1 * 1.4, o = {}; let vol = 0;
    for (const k of V[7]) { vol += k[5]; const seg = (k[0] - V[0]) / 1000 + 15; if (k[2] < piso) continue; const e = Math.max(k[1], piso); if (e > teto) break; if (vol * 60 / seg < a.med) continue; o.aberta = sai(e, k[0] + 15000); break; }
    if (V[4] > V[1] && V[4] >= piso && V[4] <= teto) { o.fecha = sai(V[4], V[6]); if (V[5] >= a.med) o.fechaVol = o.fecha; } return o; };
  for (const id of ['aberta', 'fecha', 'fechaVol']) { let livre = 0, n = 0; for (let i = 1; i < M.length && n < base.vezes; i++) { if (A[i] === 'fora') break; if (M[i][0] < livre) continue; const o = ver(i); if (!o?.[id]) continue; n++; (out[id] ||= []).push(+o[id].r.toFixed(1)); livre = o[id].at + MIN; if (id === 'aberta' && o.fecha) { (out.pa ||= []).push(+o.aberta.r.toFixed(1)); (out.pf ||= []).push(+o.fecha.r.toFixed(1)); } } }
  return out;
}
export const ARQ2 = (n = 2) => path.join(DIR(), `meu-jeito${n}.json`);
if (['rodar2', 'rodar3', 'rodar4', 'rodar5', 'rodar6', 'rodar7', 'rodar8', 'rodar9', 'rodar10', 'rodar11', 'rodar12', 'rodar13', 'rodar14', 'rodar15', 'rodar16', 'rodar17', 'rodar18', 'rodar19', 'rodar20', 'rodar21', 'rodar22'].includes(process.argv[2]) && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const nt = Number(process.argv[2].slice(5)), ARQN = () => ARQ2(nt), VS = { 2: VAR2, 3: VAR3, 4: VAR4, 5: VAR5, 6: [{ id: 'durante' }], 7: VAR7, 8: VAR8, 9: VAR9, 10: VAR10, 11: VAR11, 12: VAR12, 13: VAR13, 14: VAR14, 15: [{ id: 'durante' }], 16: VAR16, 17: VAR17, 18: VAR18, 19: VAR19, 20: VAR20, 21: VAR21, 22: VAR22 }[nt], conta = nt === 2 ? simular15 : nt === 5 ? simularSaidas : nt === 7 ? simular7 : nt === 8 ? simularU : nt === 9 ? simularBoas : nt === 10 ? simularQueda : nt === 11 ? simularFolga : nt === 12 ? simularFundo : nt === 13 ? simularRapida : nt === 14 ? simularJanela : nt === 15 ? simularCortes : nt === 16 ? simularPavio : nt === 17 ? simularRecupera : nt === 18 ? simularLimite : nt === 19 ? simularVermelhas : nt === 20 ? simularTempo : nt === 21 ? simularFolgaVolta : nt === 22 ? simularAberta : (c, o, fim) => simularVol(c, nt === 6 ? { ...o, info: true } : o, fim, VS);
  const log = (x) => console.log(`${new Date().toISOString().slice(11, 19)} [meu jeito ${nt}] ${x}`), salvar = (E) => { if (nt === 6 && E.R) { E.F = faixas(E.R); if (E.R.length % 300 === 0 || E.pronto) log(`faixas: ${Object.entries(E.F).map(([k, x]) => `${k} ${x.n} compras ${x.media}% (${x.lucro}% no lucro)`).join('; ')}`); } const t = `${ARQN()}.tmp`; writeFileSync(t, JSON.stringify(E)); renameSync(t, ARQN()); }; let E = {}; try { E = JSON.parse(readFileSync(ARQN(), 'utf8')); } catch { /* primeira vez */ }
  if (nt === 10 && E.v !== 2) E = { v: 2, ...(E.moedas ? { moedas: E.moedas } : {}) }; // 12:10: entraram -20, -30 e -35%
  if (nt === 16 && E.v !== 4) E = { v: 4, ...(E.moedas ? { moedas: E.moedas } : {}) }; // 21:00: corpo da vela e pavio com volume
  if (nt === 8 && E.v !== 3) E = { v: 3, ...(E.moedas ? { moedas: E.moedas } : {}) }; // 11:09: entrou o U de 1 min; recomeça com as mesmas moedas
  try {
    if (!E.moedas) { E.moedas = escolher(process.env.FARO_SIM_ARQUIVO || path.join(DIR(), 'sim-arquivo'), Date.now(), 14, nt === 2 ? 1000 : 1500, nt === 9 ? BOA.mcap : J.mcapMin); if (nt === 22) { const C = (JSON.parse(readFileSync(path.join(DIR(), 'jeito.json'), 'utf8')).compras || []).filter((x) => x.ok && x.at < Date.now() - 2 * 3600000), R = [...new Map(C.map((x) => [x.mint, { mint: x.mint, criada: x.at - (x.idade > 0 ? x.idade * MIN : 90 * MIN) }])).values()], tem = new Set(R.map((x) => x.mint)); E.reais = R.length; E.moedas = [...R, ...E.moedas.filter((m) => !tem.has(m.mint)).slice(0, 700)]; } if (nt === 10) E.moedas = E.moedas.filter((m) => m.criada < Date.now() - 86400000); salvar(E); }
    const r = await passada({ moedas: nt === 10 ? E.moedas.slice(0, 900) : E.moedas, E, salvar, log, VS, horas: nt === 9 || nt === 10 ? 24 : nt >= 7 ? 6 : 2, teto: nt >= 7 ? 1000 : 300, pausa: nt === 7 || nt >= 16 ? 1500 : nt >= 8 ? 700 : 400, sim: (c, fim) => conta(c, J, fim), buscar: async (m, to) => { const q = await fetch(`https://datapi.jup.ag/v2/charts/${m}?interval=${nt === 9 || nt === 10 ? '1_MINUTE' : '15_SECOND'}&to=${to}&candles=${nt >= 7 ? 1440 : 480}&type=price&quote=usd`, { signal: AbortSignal.timeout(12000) }); if (!q.ok) throw new Error(`Jupiter ${q.status}`); return ((await q.json())?.candles || []).map((c) => [c.time * 1000, +c.open, +c.high, +c.low, +c.close, +c.volume || 0]); } });
    log(`${r.pronto ? 'PRONTO' : 'parcial'}, ${r.R.length} moedas. ${VS.map((x) => `${x.id}: ${r.S[x.id].n} compras, média ${r.S[x.id].media}%, ${r.S[x.id].lucro}% com lucro`).join('; ')}`);
  } catch (e) { log(`erro: ${e.message}`); }
  process.exit(0);
}
