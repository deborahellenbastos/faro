// 23/12 (Kerah): duas carteiras seguidas que compram as mesmas moedas no mesmo segundo são a mesma pessoa. Nos sinais e
// na confluência da cópia elas contam como UMA. A simulação descobre as duplas (scanner/seletividade.mjs) e grava em
// duplas.json; a rodada, o laço ao vivo e a força leem daqui. A dupla vale 30 dias depois da última vez que foi vista
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
const ARQ = () => path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'duplas.json'), DIAS = 30;
let _lido = { at: 0, arq: null, mapa: {} };
export function agrupar(pares) {
  const pai = {}, raiz = (w) => { while (pai[w] && pai[w] !== w) w = pai[w]; return w; };
  for (const [a, b] of pares) { const [x, y] = [raiz(a), raiz(b)].sort(); pai[x] = x; pai[y] = x; }
  return Object.fromEntries(Object.keys(pai).map((w) => [w, raiz(w)]));
}
const lerPares = () => { try { return JSON.parse(readFileSync(ARQ(), 'utf8')).pares || {}; } catch { return {}; } };
export function duplas(agora = Date.now()) {
  if (_lido.arq !== ARQ() || agora - _lido.at > 60000) _lido = { at: agora, arq: ARQ(), mapa: agrupar(Object.keys(lerPares()).map((k) => k.split('|'))) };
  return _lido.mapa;
}
export const unico = (w) => duplas()[w] || w;
export const contarPessoas = (ws) => new Set([...ws].map(unico)).size;
// selet: { carteira: { espelho: [...] } }
export function gravarDuplas(selet, agora = Date.now()) {
  const P = lerPares(); let novo = false;
  for (const [w, x] of Object.entries(selet || {})) for (const o of x.espelho || []) { const k = [w, o].sort().join('|'); if (!P[k]) novo = true; P[k] = agora; }
  for (const [k, at] of Object.entries(P)) if (agora - at > DIAS * 86400000) { delete P[k]; novo = true; }
  writeFileSync(`${ARQ()}.tmp`, JSON.stringify({ pares: P })); renameSync(`${ARQ()}.tmp`, ARQ());
  if (novo) _lido.at = 0;
  return duplas(agora);
}
