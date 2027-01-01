import { daEcho } from './analyze.mjs';
// 30/12 (Kerah: "quero agilidade no meu robô"): o mesmo stop móvel, com o preço que a vigia lê a cada 3 s. Antes o topo só subia na rodada (2 min).
// O topo só vale se o preço se mantiver por `seg` segundos (o menor preço da janela), para um pico de um instante não colar o stop
export function topoSustentado(jan, now, seg = 10) {
  let i = -1; for (let k = 0; k < jan.length; k++) if (now - jan[k][0] >= seg * 1000) i = k; // última leitura de `seg` atrás ou mais
  if (i < 0) return 0; const w = jan.slice(i); if (w.length < 3 || w.some((x, k) => k && x[0] - w[k - 1][0] > 20000)) return 0; // buraco na leitura: não dá para afirmar
  return Math.min(...w.map((x) => x[1]));
}
// 01/01 (Kerah): nas compras do perfil dela o stop móvel só liga em +30% (config stopMovelKerah). Com carteira de despejo entre os donos segue o de antes (liga em +10%)
export const smDaCompra = (venda, c) => (c && !c.despejo && venda?.stopMovelKerah ? { ...(venda.stopMovel || {}), ...venda.stopMovelKerah, kerah: true } : venda?.stopMovel || {});
// Fraca entre +20% e +40%: dinheiro saindo 25% acima do que entra, em 2 leituras; com 3 ou mais alertas juntos, 1 leitura basta
export const alertasDe = (t) => (t?.safety?.alerts || []).filter((a) => ['warn', 'danger'].includes(a.level) && !['vigia', 'auto-venda'].includes(a.id) && !daEcho(a)).length + (t?.raiox?.motivos || []).filter((m) => !m.bom).length;
// 01/01/2027 13:15 (Kerah, MITOSIS: "o robô deveria dar alguma importância ao Saia, fazendo outras análises junto, nem que seja uma venda parcial"): Saia recente, compra no lucro e, no último
// minuto, saindo 25% a mais do que entra = vende METADE, uma vez por compra. O Saia sozinho não vende (ISLANDERS: veio em +5% e fechou em +72%)
export const saiaVale = ({ sai, at, op = 0, gain, feita, agora }, K) => { const S = K?.saiaMetade; return !!(K?.kerah && S?.ligado && sai && !feita && at >= op && agora - at <= (S.minutos ?? 5) * 60000 && gain >= (S.ganhoMin ?? 10)); };
// 13:32 (Kerah: "essa análise não pode ser assim que aparecer?"): o "Devolvendo o lucro" calculado aqui, a cada leitura da Jupiter (3 s), com a mesma conta da rodada (signals.mjs: chegou a +30% ou
// mais e devolveu metade), sem esperar 1 min pela rodada. topo = o maior preço que se manteve por 10 s. O "Bateu o stop móvel" não precisa: a vigia já vende por ele na hora
export const saiaAgora = (topo, ent, gain) => { const p = topo > 0 && ent > 0 ? (topo / ent - 1) * 100 : 0; return p >= 30 && gain <= p * 0.5 ? `devolvendo o lucro: chegou a +${p.toFixed(0)}%` : null; };
// 13:37 (Kerah, LOVEYDOVEY: vendida em +31% como fraca, foi a +199%): o resumo de 1 min da Jupiter atrasa uns 7 s. Dizia que entraram US$ 42 e saíram US$ 65; de verdade entraram uns US$ 480.
// Agora soma negociação por negociação (atraso de 2 a 3 s). Em moeda muito movimentada a consulta traz só os últimos segundos, o que já diz quem manda agora
export const fluxoTxs = (L, agora, seg = 60) => { const w = (Array.isArray(L) ? L : []).filter((x) => ['buy', 'sell'].includes(x?.type) && Number.isFinite(x.usdVolume) && agora - Date.parse(x.timestamp) <= seg * 1000), c = w.filter((x) => x.type === 'buy'), v = w.filter((x) => x.type === 'sell'), s = (a) => a.reduce((t, x) => t + x.usdVolume, 0); return w.length ? { entrou: s(c), saiu: s(v), nC: c.length, nV: v.length } : null; };
// E preço subindo não é fraqueza: 2% ou mais acima de algum preço dos últimos 30 s = não vende por fraqueza agora. jan = leituras [hora, preço] da vigia
export const subindo = (jan, px, agora, pct = 2) => { const w = (jan || []).filter((x) => agora - x[0] <= 30000 && x[1] > 0); return w.length > 0 && px >= Math.min(...w.map((x) => x[1])) * (1 + pct / 100); };
export const saindoMais = (f, vezes = 1.25) => !!f && f.nC + f.nV >= 5 && f.vendaUsd >= f.compraUsd * vezes;
export const estaFraca = (gain, leituras, alertas, K) => gain >= (K.fracaDePct ?? 20) && gain < (K.fracaAtePct ?? 40) && leituras >= (alertas >= (K.alertasMin ?? 3) ? 1 : 2);
export function trailVivo(v, px, ent, now, o = {}) {
  const seg = o.topoSegundos ?? 10, ganho = (x) => (x / ent - 1) * 100 + 1e-9;
  v.jan = [...(v.jan || []).filter((x) => now - x[0] <= seg * 1000 + 20000), [now, px]];
  v.topo = Math.max(v.topo || 0, topoSustentado(v.jan, now, seg));
  if (!v.stop && ganho(v.topo) < (o.ativarPct ?? 20)) return null;
  const segue = ganho(v.topo) >= (o.seguirAPartirPct ?? 20) ? v.topo * (1 - Math.max(12, o.distanciaPct ?? 12) / 100) : 0;
  v.stop = Math.max(v.stop || 0, ent * (1 + (o.minimoTravadoPct ?? 5) / 100), segue);
  return { stop: v.stop, travadoPct: ganho(v.stop) };
}

// 01/01/2027 (Kerah, Paradigm): "Liquidez caiu 31%" era só o preço corrigindo. Num pool, a liquidez em dólar acompanha a RAIZ do preço:
// preço -50% = liquidez -29% sem ninguém tirar nada. Aqui sai só o que foi tirado de verdade: compara liquidez / raiz(preço), no mesmo par.
// hist: [[quando, liquidezUsd, precoUsd, par], ...]
export function liquidezTirada(hist) {
  const H = (hist || []).filter((x) => x[1] > 0 && x[2] > 0), u = H[H.length - 1]; if (!u) return 0;
  const k = H.filter((x) => x[3] === u[3]).map((x) => x[1] / Math.sqrt(x[2]));
  return Math.max(0, (1 - k[k.length - 1] / Math.max(...k)) * 100);
}
