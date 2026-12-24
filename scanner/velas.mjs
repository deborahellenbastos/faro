// 24/12 (Kerah: "conserto dos gráficos"): velas de 1 min pela Jupiter (datapi.jup.ag), a mesma fonte que a Força e o Achar já
// usavam. Um pedido traz até 1.000 velas e junta todos os pares da moeda. Conferido contra o GeckoTerminal numa moeda antiga:
// mesmos minutos, preços com menos de 1% de diferença. O GeckoTerminal grátis caiu para uns 10 pedidos por minuto e a
// simulação ficou horas sem gráfico. Formato igual ao dele: [[segundo, abre, máx, mín, fecha, volume], ...] em ordem
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ultima = 0, pausaAte = 0;
export const GAP = Number(process.env.FARO_JUP_GAP ?? 800);
export function zerarPausa() { ultima = 0; pausaAte = 0; }
// null = a Jupiter não tem a moeda ou falhou. Erro com rateLimited = pediu pausa (1 min parado neste processo)
export async function velasJup(mint, { ate = Date.now(), n = 1000 } = {}) {
  const lim = () => Object.assign(new Error('429 limite da Jupiter (em pausa)'), { rateLimited: true });
  if (Date.now() < pausaAte) throw lim();
  const vez = Math.max(Date.now(), ultima + GAP); ultima = vez; if (vez > Date.now()) await sleep(vez - Date.now());
  const r = await fetch(`https://datapi.jup.ag/v2/charts/${mint}?interval=1_MINUTE&to=${Math.floor(ate)}&candles=${n}&type=price&quote=usd`, { signal: AbortSignal.timeout(12000) }).catch(() => null);
  if (r?.status === 429) { pausaAte = Date.now() + 60000; throw lim(); }
  if (!r?.ok) return null;
  const v = ((await r.json().catch(() => null))?.candles || []).map((c) => [c.time, +c.open, +c.high, +c.low, +c.close, +c.volume || 0]).filter((c) => c.every(Number.isFinite) && c[4] > 0 && c[0] * 1000 <= ate).sort((a, b) => a[0] - b[0]);
  return v.length ? v : null;
}
