// 23/12 (pedido da Kerah, relatórios da Muse): a aba Candidatas mostrava acerto e lucro só dentro das moedas que o Faro
// acompanha, e um robô de 200 operações em 2 h aparecia como 100% de acerto. Aqui cada candidata ganha um veredito claro:
// 'nao' (não dá para copiar), 'obs' (falta prova) ou 'sim' (vale testar na simulação), com os motivos
export const REGRAS = { holdMinSeg: 60, giroRobo: 150, giroAlto: 30, copiaMin: 8, pesoMelhor: 0.7, negPorMoeda: 20, custoPct: 3.5 };
// custoPct: slippage 1% por lado + atraso de confirmação + taxa de ~US$ 0,035 numa aposta de US$ 3
import { avaliar } from './criterio.mjs';
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
export const liquida = (soma, n) => Math.round(soma - n * REGRAS.custoPct);

// Mesmo operador em várias carteiras: 3+ moedas em comum (80% ou mais), entrando com até 5 s de diferença e segurando o mesmo tempo
export function espelhadas(L) {
  const pai = L.map((_, i) => i), raiz = (i) => (pai[i] === i ? i : (pai[i] = raiz(pai[i])));
  for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
    const A = L[i].onde, B = L[j].onde; if (!A || !B) continue;
    const com = Object.keys(A).filter((m) => B[m]); if (com.length < 3 || com.length < 0.8 * Math.max(Object.keys(A).length, Object.keys(B).length)) continue;
    const dt = med(com.map((m) => Math.abs(A[m][0] - B[m][0]))), dh = med(com.map((m) => (A[m][1] == null || B[m][1] == null ? 0 : Math.abs(A[m][1] - B[m][1]) / Math.max(10, A[m][1]))));
    if (dt <= 5000 && dh <= 0.15) pai[raiz(j)] = raiz(i);
  }
  const n = {}; L.forEach((_, i) => { n[raiz(i)] = (n[raiz(i)] || 0) + 1; });
  return L.map((_, i) => (n[raiz(i)] > 1 ? { grupo: raiz(i), n: n[raiz(i)] } : null));
}

// x: linha da candidata. real: última análise do Dexploit (histórico completo de 14 dias) ou null. giro: { dia, dias } ou null
export function veredito(x, { real = null, giro = null } = {}) {
  const nao = [], obs = [], R = REGRAS, num = (v) => Number(v).toLocaleString('pt-BR');
  if (giro?.dia >= R.giroRobo) nao.push(`robô: ~${num(giro.dia)} transações por dia`);
  else if (giro?.dia >= R.giroAlto && !real?.crit) obs.push(`gira muito: ~${num(giro.dia)} transações por dia`);
  if (x.holdMedSeg != null && x.holdMedSeg < R.holdMinSeg) nao.push(`fica só ${x.holdMedSeg} s na moeda`);
  if (x.negMed > R.negPorMoeda) nao.push(`negocia ~${x.negMed} vezes na mesma moeda`);
  if (x.espelho) nao.push(`mesmo operador em ${x.espelho.n} carteiras`);
  if (x.pesoMelhor >= R.pesoMelhor) nao.push(`${Math.min(100, Math.round(x.pesoMelhor * 100))}% do lucro veio de uma moeda só`);
  if (x.copiaN >= 3 && x.copiaLiq <= 0) nao.push('copiar teria dado prejuízo');
  else if (x.copiaN >= 3 && x.copiaSemTop != null && x.copiaSemTop <= 0) obs.push('a cópia só fica no lucro por causa de uma moeda');
  if (!real?.crit && x.lixo?.n >= 8 && x.lixo.pct > 35) nao.push(`compra lixo: ${x.lixo.pct}% das moedas morreram em 1 h`);
  // 23/12: com o histórico medido, valem os critérios da Kerah (scanner/criterio.mjs)
  if (real?.crit) { const c = avaliar(real.crit, { lixo: x.lixo }); nao.push(...c.nao); obs.push(...c.obs); }
  else if (real) {
    if (/^(Robô|Sniper|Perde|Sorte)/.test(real.veredito || '')) nao.push(`histórico completo: ${real.veredito.replace(/ \(.*/, '').toLowerCase()}`);
    else if (/^Pouco ativa/.test(real.veredito || '')) obs.push('histórico completo: pouco ativa');
    if (real.diasAtivos != null && real.diasAtivos < 10) obs.push(`operou em ${real.diasAtivos} dos últimos 14 dias`);
    obs.push('falta medir com os seus critérios');
  } else obs.push('falta ver o histórico completo');
  if (x.copiaN < R.copiaMin) obs.push(`só ${x.copiaN} ${x.copiaN === 1 ? 'moeda medida' : 'moedas medidas'} (mínimo ${R.copiaMin})`);
  return nao.length ? { v: 'nao', motivos: nao } : obs.length ? { v: 'obs', motivos: obs } : { v: 'sim', motivos: [`cópia no lucro em ${x.copiaN} moedas, mesmo sem a melhor`] };
}
export const ORDEM = { sim: 0, obs: 1, nao: 2 };
