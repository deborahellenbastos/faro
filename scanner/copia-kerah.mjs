// 01/01/2027 17:07 (Kerah: "já coloca pra copiar ela lá no Kerah, não quero desligar as outras compras, mas aí já aproveitamos dela com a entrada junto"):
// com o perfil Kerah ligado, copia também as carteiras de config seguir.compraAuto.perfilValidado.noKerah (hoje só a 7eJ9, a 1ª 💎), na hora em que elas compram, sem esperar as velas verdes.
// Começa pequeno: US$ 1 por moeda, 10 compras, e para. As outras compras do perfil Kerah seguem iguais. Saída: a carteira vendeu, vende; stop de -15%; golpe sempre vende.
// É a conta que deu 💎 a ela (entra 15 s depois, stop de -15%, sai junto). Não tem o limite de 15 min nem o de 2 h do perfil Cópia. Depois de 24 h valem as regras normais do perfil.
// Quem liga é a Kerah, no botão "Copiar 7eJ9" do painel (começa desligado). Perdeu o 💎: para de comprar. Compra auto desligada: também não compra. As abertas seguem até a saída
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const DIR = () => process.env.FARO_PUSH_DIR || '/var/lib/faro', BOTAO = () => path.join(DIR(), 'copia-kerah.json'), SAIDA = () => process.env.FARO_COPIA_KERAH || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'copia-kerah.json');
const ler = (a, v) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return v; } }, gravar = (a, j) => { mkdirSync(path.dirname(a), { recursive: true }); const t = `${a}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(j)); renameSync(t, a); };
export const ligada = () => ler(BOTAO(), {}).on === true;
export function salvar(on) { if (typeof on !== 'boolean') throw new Error('Escolha entre ligar e desligar'); gravar(BOTAO(), { ...ler(BOTAO(), {}), on, at: Date.now() }); return { on }; }
// 01/01 21:37 (Kerah: "banca maior para as 💎, por confiar nas transações dela"): valor próprio da cópia, separado do valor das moedas novas. Começa em US$ 1 (config); só ela troca
export const VALORES = [1, 2, 3, 5, 10], valor = (K, b = ler(BOTAO(), {})) => (VALORES.includes(b.usd) ? b.usd : K?.usd ?? 1);
export function salvarValor(usd) { const u = Number(usd); if (!VALORES.includes(u)) throw new Error('valor fora da lista'); gravar(BOTAO(), { ...ler(BOTAO(), {}), usd: u, usdAt: Date.now() }); return { usd: u }; }
const curto = (w) => String(w).slice(0, 4), din = (v) => `${v < 0 ? '-' : '+'}US$ ${Math.abs(v).toFixed(2).replace('.', ',')}`;
export const minhas = (auto) => (auto.compras || []).filter((c) => c.ok && c.kerah), abertas = (auto) => minhas(auto).filter((c) => !c.fim);
// A carteira que pode comprar agora: está na lista, segue com 💎 e ainda há compras a fazer
export function carteiras(K, seguidas, auto) { if (!K?.ligado || minhas(auto).length >= (K.max ?? 10)) return []; return seguidas.filter((w) => w?.ligado !== false && (K.carteiras || []).includes(w.endereco) && String(w.apelido || '').trim().startsWith('💎')); }
// Roda a cada volta do laço: resultado das vendas da vigia, a carteira que zerou sem o laço ver a venda, e a moeda que a Kerah vendeu à mão. Devolve true se mudou algo
export async function cuidar(auto, { sold = {}, saldoDe, eu, log = () => {}, now = Date.now() }) {
  let mudou = false; const fecha = (c, r) => { Object.assign(c, { fim: now, ...r }); mudou = true; log(`cópia no Kerah: ${c.symbol} fechou${c.r != null ? ` com ${c.r >= 0 ? '+' : ''}${c.r}%` : ''}: ${c.por || ''}`); };
  for (const c of abertas(auto)) {
    const s = sold[c.mint]; if (s?.ok && s.at >= c.at && s.outSol != null) { fecha(c, { por: s.why, saiu: s.outSol, r: +((s.outSol / c.sol - 1) * 100).toFixed(1) }); continue; }
    if (!saldoDe || now - c.at < 90000 || now - (c.vi || 0) < 60000) continue; c.vi = now; mudou = true;
    if (eu) { const m = await saldoDe(eu, c.mint).catch(() => null); if (m != null) { c.semEu = m > 1e-6 ? 0 : (c.semEu || 0) + 1; if (c.semEu >= 3) { fecha(c, { por: 'vendida por você' }); continue; } } }
    if (auto.sairValidado?.[c.mint]) continue; const d = await saldoDe(c.carteiraEnd, c.mint).catch(() => null); if (d == null) continue; c.semEla = d > 1e-6 ? 0 : (c.semEla || 0) + 1;
    if (c.semEla >= 2) { (auto.sairValidado ||= {})[c.mint] = { at: now, motivo: `${curto(c.carteiraEnd)} não tem mais ${c.symbol}: vendendo a nossa também` }; log(`cópia no Kerah: ${auto.sairValidado[c.mint].motivo}`); }
  }
  return mudou;
}
export function resumo(auto) { const L = minhas(auto), f = L.filter((c) => c.r != null); return { n: L.length, abertas: abertas(auto).length, fechadas: f.length, lucro: f.filter((c) => c.r > 0).length, somaUsd: +f.reduce((s, c) => s + c.usd * c.r / 100, 0).toFixed(2) }; }
export async function fim(auto, K, avisar) {
  const R = resumo(auto); if (R.n < (K.max ?? 10) || R.abertas || auto.kerahContou) return false; auto.kerahContou = Date.now(); const q = (K.carteiras || []).map(curto).join(', ');
  await avisar?.({ titulo: `💎 ${q}: ${R.n} cópias feitas`, texto: `${R.lucro} de ${R.fechadas} no lucro, ${din(R.somaUsd)}. ${minhas(auto).map((c) => `${c.symbol} ${c.r != null ? `${c.r >= 0 ? '+' : ''}${Math.round(c.r)}%` : 'vendida por você'}`).join(', ')}. O robô parou de copiar; as outras compras do perfil Kerah seguem.`, chave: 'copia-kerah-fim' }).catch?.(() => {}); return true;
}
// o que o painel lê (docs/copia-kerah.json, fora do git)
export const paraPainel = (auto, K, { on = ligada(), compraAuto = true, tem = true, now = Date.now() } = {}) => ({ at: now, on, compraAuto, diamante: tem, nomes: (K.carteiras || []).map(curto), usd: valor(K), valores: VALORES, max: K.max ?? 10, ...resumo(auto), compras: minhas(auto).slice(-20).map((c) => ({ s: c.symbol, m: c.mint, at: c.at, r: c.r ?? null, fim: !!c.fim })) });
export const publicar = (j) => { try { gravar(SAIDA(), j); } catch { /* painel sem o arquivo */ } };
