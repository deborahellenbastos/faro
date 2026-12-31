// 31/12 05:20 (Kerah: "pode trazer a nnnL mas só pra pegar moeda bem no início, o importante vai ser nosso filtro"): carteira FONTE. Só mostra a moeda para o
// perfil Kerah: não é seguida, não avisa, não é copiada, não entra nas simulações nem afrouxa a regra do dev. Vale a 1ª compra dela, com a moeda até ateMin minutos de vida.
// 05:23 (Kerah: "ela compra e vende muuuitas vezes na mesma moeda e isso iria me prejudicar"): a marca de despejo da fonte não vale. A venda dela não mexe na posição, o stop
// móvel segue o normal e a moeda não é recusada por ela ser dona. As outras carteiras de despejo continuam valendo.
// Lista em config.json (perfilKerah.fontes). ao-vivo.mjs lê as compras, jeito.mjs usa, farejadora.mjs mede o lixo (75% ou mais = para de trazer sozinha)
import { readFileSync, writeFileSync, renameSync } from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const MIN = 60000, DIA = 86400000, CFG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config.json');
export const ARQ = () => path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'fontes.json');
export const lerFontes = (cfg, seguidas = []) => { const S = new Set(seguidas.map((w) => w.endereco)); return (cfg?.perfilKerah?.fontes || []).filter((f) => f?.endereco && f.ligado !== false && !S.has(f.endereco)).map((f) => ({ endereco: f.endereco, apelido: f.nome || f.endereco.slice(0, 4), fonte: true, ateMin: f.ateMin || 15 })); };
let _E = null, _at = 0; export function enderecosFontes() { if (!_E || Date.now() - _at > MIN) { try { _E = new Set(lerFontes(JSON.parse(readFileSync(CFG, 'utf8'))).map((f) => f.endereco)); } catch { _E ||= new Set(); } _at = Date.now(); } return _E; }
export const semFontes = (L, F = enderecosFontes()) => ([...F].some((w) => L?.[w]) ? Object.fromEntries(Object.entries(L).filter(([w]) => !F.has(w))) : L);
// Só a 1ª compra dela em cada moeda. null = ela já tinha comprado
export function daFonte(w, o, at, ja) { return ja.some((c) => c.carteira === w.endereco && c.mint === o.mint) ? null : { mint: o.mint, carteira: w.endereco, symbol: null, sol: +(-o.sol).toFixed(4), tokens: o.tokens, at, fonte: w.apelido, ateMin: w.ateMin }; }
// Hora em que a moeda nasceu (Jupiter), até 50 por consulta. O DexScreener não serve: na moeda que migrou ele dá a hora da migração, e moeda velha pareceria nova
export async function nascimentos(mints) {
  const r = await fetch(`https://datapi.jup.ag/v1/assets/search?query=${mints.slice(0, 50).join(',')}`, { signal: AbortSignal.timeout(6000) }); if (!r.ok) throw new Error(`Jupiter ${r.status}`);
  const o = {}; for (const x of (await r.json()) || []) { const t = Math.min(...[x.createdAt, x.firstPool?.createdAt].map((y) => Date.parse(y)).filter(Number.isFinite)); if (Number.isFinite(t)) o[x.id] = t; } return o;
}
// Marca nova: true/false. Sem resposta fica sem marca (não traz moeda) e tenta de novo na próxima volta
export async function conferirIdade(brutas, now, buscar = nascimentos) {
  const P = brutas.filter((c) => c.fonte && c.nova == null && now - c.at < 30 * MIN); if (!P.length) return []; const N = await buscar([...new Set(P.map((c) => c.mint))]), F = [];
  for (const c of P) if (N[c.mint]) { c.idadeSeg = Math.max(0, Math.round((c.at - N[c.mint]) / 1000)); c.nova = c.at - N[c.mint] <= c.ateMin * MIN; F.push(c); } return F;
}
// Guarda 14 dias para a farejadora medir: { carteira: { nome, m: { moeda: hora } } }
export const lerGuardadas = () => { try { return JSON.parse(readFileSync(ARQ(), 'utf8')); } catch { return {}; } };
export function guardar(G, L, now) { for (const c of L) if (c.nova) { const x = (G[c.carteira] ||= { m: {} }); x.nome = c.fonte; x.m[c.mint] ??= c.at; } for (const x of Object.values(G)) for (const [m, t] of Object.entries(x.m)) if (now - t > 14 * DIA) delete x.m[m]; return G; }
export const gravarGuardadas = (G) => { writeFileSync(`${ARQ()}.tmp`, JSON.stringify(G)); renameSync(`${ARQ()}.tmp`, ARQ()); };
