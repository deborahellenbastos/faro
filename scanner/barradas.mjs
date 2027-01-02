// 02/01/2027 08:27 (Kerah: "Quero sim, pf"): SIMULAÇÃO EM SILÊNCIO das moedas que o perfil Kerah não compra só porque um dono já participou de golpe antigo. Mesma entrada dela (queda, 2ª verde, todos os outros filtros) e a saída
// da simulação (ensaio.mjs: stop de -15%, móvel desde +30%, metade em +100%). Serve para saber se a regra protege ou tira lucro. Para comparar, cada compra de verdade (normal) também é seguida aqui com a mesma saída de faz de conta.
// Nunca compra: não recebe a carteira nem a chave. Não muda nada na compra de verdade. Corre por fora do laço, para não atrasar
import * as N from './ensaio.mjs';
export const SB = { usd: 3, meta: 20, horas: 7 };
export const envolvida = (E, m, so) => so(E.fora?.[m]?.por) || !!E.nota?.[m]?.env;
export function juntar(B, E, so, now = Date.now()) { // quem está barrada só por dono de golpe
  B.desde ||= now; B.env ||= {}; B.compras ||= []; B.livres ||= []; B.provado = 1; B.provadoAnalise = 1; B.provadoBoa = 1;
  for (const m of new Set([...Object.keys(E.fora || {}), ...Object.keys(E.nota || {})])) if (!B.env[m] && envolvida(E, m, so)) B.env[m] = now;
  for (const [m, at] of Object.entries(B.env)) if (now - at > SB.horas * 3600000) delete B.env[m];
  for (const x of E.compras || []) if (x.ok && !x.volta && !x.correu && !x.prova && x.usd > 1 && x.at >= B.desde && x.px > 0 && !B.livres.some((y) => y.mint === x.mint && y.at === x.at)) B.livres.push({ mint: x.mint, symbol: x.symbol, at: x.at, px: x.px, usd: SB.usd, ok: true });
  // o dono apareceu na hora da compra, com a moeda já armada: passa para cá do jeito que está, para não perder justamente essa entrada
  B.arm ||= {}; const min = Math.floor(now / 60000); for (const [m, a] of Object.entries(E.arm || {})) if (a.min === min && E.nota?.[m]?.env && !B.arm[m]) { B.arm[m] = { ...a, feito: false, ok: 0, por: null }; (B.dev ||= {})[m] = { ...E.dev?.[m] }; (B.nota ||= {})[m] = { ...E.nota[m], env: false }; if (E.copia?.[m]?.ok) (B.copia ||= {})[m] = { ...E.copia[m] }; (B.vela ||= {})[m] = min; if (B.fora) delete B.fora[m]; }
  return B;
}
export function ligacoes(B, d, log) {
  const b = N.ligacoes(B, d, () => {}); delete b.segurar; delete b.mesmoNome;
  return { ...b, log: (s) => { if (/^COMPROU/.test(s)) log(`barradas por dono de golpe (simulação): ${s}`); }, candidatas: async (now) => new Map([...(d.ultC || await d.candidatas(now))].filter(([m]) => B.env?.[m])), dev: (m, i, livre) => d.dev(m, i, livre, false, true), ...(d.nota ? { nota: async (m, i) => ({ ...(await d.nota(m, i)), env: false }) } : {}) };
}
export async function seguir(B, d, log, now = Date.now()) {
  const L = [...(B.compras || []), ...(B.livres || [])].filter((x) => x.ok && !x.fim); if (!L.length) return 0; const px = await d.precos([...new Set(L.map((x) => x.mint))]).catch(() => null); if (!px) return 0; let n = 0;
  for (const x of L) if (N.passo(x, px[x.mint], now)) { n++; log(`barradas (simulação): ${x.symbol} ${B.livres.includes(x) ? '[livre, para comparar] ' : ''}fechou ${x.r >= 0 ? '+' : ''}${x.r}% (${x.por})`); }
  B.compras = B.compras.slice(-300); B.livres = B.livres.slice(-300); return n;
}
const conta = (L) => { const f = (L || []).filter((x) => x.r != null), R = f.map((x) => x.r), md = (A) => (A.length ? +(A.reduce((s, y) => s + y, 0) / A.length).toFixed(1) : null), M = Math.max(...R); return { n: f.length, lucro: R.filter((y) => y > 0).length, media: md(R), semMelhor: R.length > 1 ? md(R.filter((_, k) => k !== R.indexOf(M))) : null, usd: +f.reduce((s, x) => s + SB.usd * x.r / 100, 0).toFixed(2), abertas: (L || []).filter((x) => x.ok && !x.fim).length }; };
export const placar = (B) => ({ desde: B.desde || null, olhando: Object.keys(B.env || {}).length, barradas: conta(B.compras), livres: conta(B.livres), ultimas: (B.compras || []).slice(-20).reverse().map((x) => ({ mint: x.mint, symbol: x.symbol, at: x.at, px: x.px, r: x.r ?? null, por: x.por || null })) });
export function aviso(B, now = Date.now()) { // uma vez, com 20 fechadas
  const p = placar(B), b = p.barradas, l = p.livres, pc = (v) => (v == null ? '-' : `${v >= 0 ? '+' : ''}${String(v).replace('.', ',')}%`); if (B.avisou || b.n < SB.meta) return null; B.avisou = now;
  return { titulo: `🧪 ${b.n} barradas por dono de golpe: ${pc(b.media)}`, texto: `Se o robô tivesse comprado: ${b.lucro} de ${b.n} no lucro, média de ${pc(b.media)}. As que ele comprou, com a mesma conta: ${l.lucro} de ${l.n}, média de ${pc(l.media)}. Foi só simulação, a regra segue como está.`, chave: 'barradas-sim-20' };
}
