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
export const alertasDe = (t) => (t?.safety?.alerts || []).filter((a) => ['warn', 'danger'].includes(a.level) && !['vigia', 'auto-venda'].includes(a.id)).length + (t?.raiox?.motivos || []).filter((m) => !m.bom).length;
// 01/01/2027 13:15 (Kerah, MITOSIS: "o robô deveria dar alguma importância ao Saia, fazendo outras análises junto, nem que seja uma venda parcial"): Saia recente, compra no lucro e, no último
// minuto, saindo 25% a mais do que entra = vende METADE, uma vez por compra. O Saia sozinho não vende (ISLANDERS: veio em +5% e fechou em +72%)
export const saiaVale = ({ sai, at, op = 0, gain, feita, agora }, K) => { const S = K?.saiaMetade; return !!(K?.kerah && S?.ligado && sai && !feita && at >= op && agora - at <= (S.minutos ?? 5) * 60000 && gain >= (S.ganhoMin ?? 10)); };
// 13:32 (Kerah: "essa análise não pode ser assim que aparecer?"): o "Devolvendo o lucro" calculado aqui, a cada leitura da Jupiter (3 s), com a mesma conta da rodada (signals.mjs: chegou a +30% ou
// mais e devolveu metade), sem esperar 1 min pela rodada. topo = o maior preço que se manteve por 10 s. O "Bateu o stop móvel" não precisa: a vigia já vende por ele na hora
export const saiaAgora = (topo, ent, gain) => { const p = topo > 0 && ent > 0 ? (topo / ent - 1) * 100 : 0; return p >= 30 && gain <= p * 0.5 ? `devolvendo o lucro: chegou a +${p.toFixed(0)}%` : null; };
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

