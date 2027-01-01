// Histórico completo de uma carteira no Dexploit (14 dias) e o veredito. Saiu de dexploit-diario.mjs em 23/12, sem mudar a
// conta, para a análise diária e o "Achar carteiras" (scanner/achar.mjs) usarem a mesma regra. Gasta 2 ou 3 chamadas
import { medir, porMoeda, precosDe } from './criterio.mjs';
const diaBr = (t) => new Date(t - 3 * 3600000).toISOString().slice(0, 10);
export async function historicoCarteira(dx, w, { d14, dia, info = {}, campos = null, paginas = 2, solUsd = null, cedo = false }) {
  const p = await dx(`/wallets/${w}/pnl/basic`);
  let j = await dx(`/wallets/${w}/trades?limit=100`); let tr = j.trades || [];
  // 23/12: até 3 páginas no Achar carteiras (300 negociações), para o giro e os dias ativos não saírem de um pedaço da janela
  let cheia = tr.length >= 100;
  // 31/12 22:42: 100 negociações em menos de 24 h já reprovam pelo giro. Com 'cedo' não gasta as outras páginas
  const corrida = cedo && cheia && tr[0].timestamp - tr[tr.length - 1].timestamp < 86400000;
  for (let k = 1; !corrida && k < paginas && cheia && j.next_before && tr[tr.length - 1].timestamp > d14; k++) { j = await dx(`/wallets/${w}/trades?limit=100&before=${j.next_before}`); tr = tr.concat(j.trades || []); cheia = (j.trades || []).length >= 100; }
  const completo = !cheia || !j.next_before || tr[tr.length - 1].timestamp <= d14;
  const sig = new Set(); tr = tr.filter((t) => t.timestamp >= d14 && !sig.has(t.signature) && sig.add(t.signature));
  const dias = new Set(tr.map((t) => diaBr(t.timestamp))).size;
  const per = {};
  for (const t of tr) { const x = per[t.mint] ||= { pnl: 0, vendeu: false, fb: Infinity, fs: Infinity }; if (t.is_buy) x.fb = Math.min(x.fb, t.timestamp); else { x.vendeu = true; x.pnl += t.pnl_delta_sol || 0; x.fs = Math.min(x.fs, t.timestamp); } }
  // 14/12 (Kerah: "entrada super baixa e lucro alto, fazem isso com recorrência?"): quanto põe por moeda e em
  // quantas moedas multiplicou (lucro >= 100% do que pôs), e quantas dessas com entrada pequena (até 0,5 SOL)
  if (campos && !campos.camposTrade && tr[0]) campos.camposTrade = Object.keys(tr[0]).slice(0, 40);
  const solDe = (t) => Math.abs(Number(t.sol_amount ?? t.amount_sol ?? t.sol ?? t.quote_amount ?? t.sol_value ?? t.native_amount ?? NaN));
  for (const t of tr) if (t.is_buy) { const v = solDe(t); if (Number.isFinite(v)) per[t.mint].buy = (per[t.mint].buy || 0) + v; }
  const compras = Object.values(per).map((x) => x.buy).filter((v) => v > 0).sort((a, b) => a - b);
  const mult = Object.values(per).filter((x) => x.vendeu && x.buy > 0 && x.pnl >= x.buy);
  const ms = Object.values(per), fech = ms.filter((x) => x.vendeu);
  const holds = ms.filter((x) => Number.isFinite(x.fb) && Number.isFinite(x.fs) && x.fs >= x.fb).map((x) => (x.fs - x.fb) / 60000).sort((a, b) => a - b);
  const pnls = fech.map((x) => x.pnl).sort((a, b) => b - a), tot = pnls.reduce((a, b) => a + b, 0);
  const L = { carteira: w, origem: info.origem, repeteEm: info.repete || 1, lucroUsd: Math.round(p.realized_usd || 0), acerto: p.win_rate ?? null, vendas: p.sell_count ?? null, moedas: ms.length, moedasVendidas: fech.length, moedasLucro: fech.filter((x) => x.pnl > 0).length,
    holdMin: holds.length ? Math.round(holds[Math.floor(holds.length / 2)]) : null, pesoMelhor: tot > 0 ? +(pnls[0] / tot).toFixed(2) : null, diasAtivos: dias, dia, seguindo: 'Não',
    compraMedianaSol: compras.length ? +compras[Math.floor(compras.length / 2)].toFixed(3) : null, moedas2x: compras.length ? mult.length : null, moedas2xPequenas: compras.length ? mult.filter((x) => x.buy <= 0.5).length : null };
  L.veredito = (L.vendas || 0) > 5000 || (L.holdMin != null && L.holdMin < 1) ? 'Robô (não dá para copiar)'
    // 13/12 (pedido da Kerah): fugir dos snipers. As ⭐ de 12/12 seguravam a moeda 0,2 a 2,7 min (mediana) e entravam
    // em 700 a 1.900 moedas por dia: lucram em segundos, e a cópia com atraso pega o despejo. Mediana abaixo de
    // 5 min ou mais de 1.500 vendas em 14 dias = sniper, não entra nas seguidas
    : (L.vendas || 0) > 1500 || (L.holdMin != null && L.holdMin < 5) ? 'Sniper (entra e sai rápido demais para copiar)'
    : L.lucroUsd < 0 ? 'Perde no geral'
    : L.pesoMelhor != null && L.pesoMelhor >= 0.85 ? 'Sorte numa moeda'
    : dias < 5 ? 'Pouco ativa'
    : L.lucroUsd >= 500 && L.pesoMelhor != null && L.pesoMelhor <= 0.5 && L.holdMin != null && L.holdMin >= 1 ? 'Candidata (lucro espalhado)'
    : 'Observar';
  // 23/12: os critérios da Kerah (scanner/criterio.mjs), com o que ela ainda não vendeu no preço de hoje
  try { const agora = d14 + 14 * 86400000, ms2 = porMoeda(tr).filter((m) => m.cSol > 0).map((m) => m.mint); L.crit = medir(tr, { agora, completo, solUsd, precos: solUsd ? await precosDe(ms2, solUsd) : null }); } catch (e) { L.critErro = e.message; }
  return L;
}
