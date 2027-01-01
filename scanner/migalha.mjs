// 01/01 10:16 (Kerah, faucat: "recebi outra moeda de 0,01 e não gosto que pareça que comprei, me dando notificação"): tiquinho que alguém mandou para a carteira.
// Vai direto para Mortas, sem aviso e sem vigia. Só volta a aparecer se passar de US$ 1 (caso raro da que subiu 1.000%). Compra de verdade nunca entra aqui.
export const TETO = 1, SEM_HISTORICO = 0.25;
export const semCompra = (t) => !(t?.history || []).some((o) => o.tokens > 0 && !o.est && Math.abs(o.sol || 0) > 0.003) && (t?.position?.spentUsd || 0) < 0.25;
export const recebida = (t) => semCompra(t) && (t?.history || []).some((o) => o.tokens > 0 && o.est);
export const ehMigalha = (t, v = t?.position?.valueUsd > 0 ? t.position.valueUsd : (t?.heldAmount || 0) * (t?.priceUsd || 0)) => !!t?.held && (recebida(t) ? v < TETO : semCompra(t) && v > 0 && v < SEM_HISTORICO);
// Na vigia: separa o que acabou de aparecer na carteira sem ser compra do robô. Sem preço ainda, espera até 20 s antes de tratar como compra
export function separar(novas, px, visto, now = Date.now()) {
  const migalhas = [], espera = []; for (const h of novas) { const p = Number(px?.[h.mint]) || 0; if (p > 0) { if (p * h.amount < SEM_HISTORICO) migalhas.push(h.mint); delete visto[h.mint]; } else { visto[h.mint] ||= now; if (now - visto[h.mint] < 20000) espera.push(h.mint); } } return { migalhas, espera };
}
