// 23/12 (Kerah: "não ficar atirando em qualquer moeda para pegar lixo"; método da Muse): quanto lixo cada carteira seguida
// compra. Cada 1ª compra de US$ 5 ou mais numa moeda vira uma de três:
//  queda  = regra da Muse: caiu 80%+ do pico em até 1 h sem voltar em 2 h, ou 60%+ em 5 min, ou 50%+ numa vela de 1 min
//  parada = parou de negociar em até 1 h. A Muse não conta estas, mas moeda que nasce em ~US$ 1,7 mil não tem de onde cair
//           80%: ela morre parada, com o dinheiro preso
//  ok     = o resto
// Selos dela: até 15% = seletiva, 15% a 35% = mista, acima = compra lixo. Com menos de 15 compras não dá selo
import { readFile, writeFile, rename, readdir } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
export const MIN_COMPRAS = 15, MIN_SOL = 0.08, DIAS = 14;
const HORA = 3600000;

// null = ainda não dá para saber (menos de 2 h desde a compra e a moeda segue viva)
export function classificar(velas, at, agora, acabou = false) {
  const V = (velas || []).filter((v) => v[0] * 1000 + 60000 > at && v[0] * 1000 <= at + 2 * HORA); if (!V.length) return null;
  let pico = 0, alvo = null;
  for (let i = 0; i < V.length; i++) {
    const [ts, o, h, , c] = V[i], t = ts * 1000;
    if (i > 0 && c <= o * 0.5) return 'queda'; // a vela da própria compra pode ter começado antes dela
    const ini = V.find((x) => ts - x[0] <= 300); if (ini && V.indexOf(ini) < i && c <= Math.max(...V.slice(V.indexOf(ini), i).map((x) => x[4])) * 0.4) return 'queda';
    pico = Math.max(pico, i === 0 ? Math.max(o, c) : h);
    if (alvo == null && t <= at + HORA && c <= pico * 0.2) alvo = { i, pico };
  }
  if (alvo && !V.slice(alvo.i).some((v) => v[4] >= alvo.pico * 0.5)) return 'queda';
  const ult = velas[velas.length - 1][0] * 1000;
  if (ult - at <= HORA && agora - ult >= 15 * 60000 && (acabou || agora - at >= 75 * 60000)) return 'parada';
  return acabou || agora - at >= 2 * HORA ? 'ok' : null;
}
// Dias antigos: o arquivo não guarda as velas, só o resumo da vida da moeda. "queda" aqui é -90% (conta um pouco a menos)
export function daVida(vida, at) {
  if (!vida) return null;
  if (vida.morteAt && vida.morteAt >= at && vida.morteAt - at <= HORA) return 'queda';
  if (vida.despencou && vida.topoAt + 60000 >= at && vida.topoAt - at <= HORA) return 'queda';
  return vida.ultimaAt && vida.ultimaAt - at <= HORA ? 'parada' : 'ok';
}
export function primeiras(ev) { const s = new Map(); for (const e of ev) if (e.t === 'c' && !String(e.w).startsWith('_') && !s.has(e.w)) s.set(e.w, e); return [...s.values()].filter((e) => (e.sol || 0) >= MIN_SOL); }

// B: { carteira: { moeda: [hora, 'queda'|'parada'|'ok', estimada 0/1, cópia % ou null] } }
export async function lerSelet(dir) { try { return JSON.parse(await readFile(path.join(dir, 'seletividade.json'), 'utf8')); } catch { return { feitos: [], c: {} }; } }
export async function gravarSelet(dir, B) { const a = path.join(dir, 'seletividade.json'); await writeFile(`${a}.tmp`, JSON.stringify(B)); await rename(`${a}.tmp`, a); }
const por = (B, w, mint, x) => { const m = (B.c[w] ||= {}); if (m[mint] && !m[mint][2] && x[2]) return; m[mint] = x; }; // medida no gráfico vale mais que estimativa
export function anotar(B, m, velas, agora) {
  for (const e of primeiras([...(m.ev || [])].sort((a, b) => a.at - b.at))) {
    const r = classificar(velas, e.at, agora, !!m.fim); if (!r) continue;
    const l = m.an?.linhas?.find((x) => x.w === e.w && x.e === '15s'), v = l?.r?.deg; por(B, e.w, m.mint, [e.at, r, 0, v != null && Math.abs(v) <= 1e5 ? +Number(v).toFixed(1) : null]);
  }
}
// Um arquivo por rodada, dos mais novos para os mais antigos, só até DIAS atrás
export async function lerAntigos(B, dirArquivo, agora) {
  const corte = new Date(agora - DIAS * 86400000).toISOString().slice(0, 10);
  const falta = (await readdir(dirArquivo).catch(() => [])).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl\.gz$/.test(n) && n.slice(0, 10) >= corte && n.slice(0, 10) <= (B.ate ||= new Date(agora).toISOString().slice(0, 10)) && !B.feitos.includes(n)).sort().reverse();
  if (!falta.length) return 0;
  for (const l of gunzipSync(await readFile(path.join(dirArquivo, falta[0]))).toString().split('\n')) {
    if (!l) continue; let x; try { x = JSON.parse(l); } catch { continue; }
    for (const e of primeiras((x.ev || []).map(([w, t, at, sol]) => ({ w, t, at, sol })).sort((a, b) => a.at - b.at))) {
      const r = daVida(x.vida, e.at); if (!r) continue;
      const v = (x.linhas || []).find((y) => y.w === e.w && y.e === '15s')?.r?.deg; por(B, e.w, x.mint, [e.at, r, 1, v != null && Math.abs(v) <= 1e5 ? +Number(v).toFixed(1) : null]);
    }
  }
  B.feitos.push(falta[0]); return falta.length;
}
export const selo = (n, pct) => (n < MIN_COMPRAS ? 'poucas' : pct <= 15 ? 'seletiva' : pct <= 35 ? 'mista' : 'lixo');
export function resumir(B, agora, custoPct = 3.5) {
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }, out = {};
  for (const [w, M] of Object.entries(B.c)) {
    for (const [k, x] of Object.entries(M)) if (agora - x[0] > DIAS * 86400000) delete M[k];
    const L = Object.values(M), n = L.length; if (!n) { delete B.c[w]; continue; }
    const q = L.filter((x) => x[1] === 'queda').length, p = L.filter((x) => x[1] === 'parada').length, c = L.map((x) => x[3]).filter((v) => v != null), pct = Math.round((q + p) / n * 100);
    out[w] = { n, pct, queda: Math.round(q / n * 100), parada: Math.round(p / n * 100), est: Math.round(L.filter((x) => x[2]).length / n * 100), selo: selo(n, pct), copiaN: c.length, copiaMed: c.length ? +(c.reduce((a, v) => a + v, 0) / c.length - custoPct).toFixed(1) : null, acerto: c.length ? Math.round(c.filter((v) => v > custoPct).length / c.length * 100) : null };
  }
  // mesma pessoa em duas carteiras: 5+ moedas em comum (80% ou mais das duas), compradas com até 5 s de diferença
  const K = Object.keys(out).filter((w) => out[w].n >= 5);
  for (let i = 0; i < K.length; i++) for (let j = i + 1; j < K.length; j++) {
    const a = B.c[K[i]], b = B.c[K[j]], na = out[K[i]].n, nb = out[K[j]].n; if (Math.min(na, nb) < 0.8 * Math.max(na, nb)) continue;
    const com = Object.keys(a).filter((m) => b[m]); if (com.length < 5 || com.length < 0.8 * Math.max(na, nb) || med(com.map((m) => Math.abs(a[m][0] - b[m][0]))) > 5000) continue;
    (out[K[i]].espelho ||= []).push(K[j]); (out[K[j]].espelho ||= []).push(K[i]);
  }
  return out;
}
