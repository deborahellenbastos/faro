// 31/12 14:04 (Kerah: "colocar ele pra olhar as moedas que estão em análise, com os mesmos filtros, e comprar de lá também"): as moedas em alta que a rodada põe em Análise
// (GeckoTerminal, migradas, impulsos) também vão para a fila do perfil Kerah. A que passa para o Radar continua na fila. Quem decide a compra são as regras do perfil.
// Ficam de fora: bloqueada, reprovada por ela, na carteira e a que só veio dos rankings da Jupiter (config busca.jupiter.compraReal, regra antiga).
// Primeiro uma compra de teste de US$ 1 vinda daqui (regra dela de 07/12); comprou e vendeu certo, passa para o valor cheio (provadoAnalise em jeito.mjs)
import { readFileSync, writeFileSync, renameSync } from 'node:fs'; import path from 'node:path';
const H = 3600000, ARQ = () => path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'analise-fonte.json');
export function escolher(tokens, now, { jupiter = false, max = 90 } = {}) {
  return Object.values(tokens || {}).filter((t) => t?.mint && ['nova', 'aguardando', 'aprovada'].includes(t.status) && !t.held && !t.bloqueado && !t.reprovadaManual && (jupiter || !t.soJupiter) && now - (t.firstSeen || 0) < 6 * H && !(t.mcapUsd > 0 && t.mcapUsd < 2000))
    .sort((a, b) => b.firstSeen - a.firstSeen).slice(0, max).map((t) => ({ mint: t.mint, symbol: t.symbol || null, at: t.firstSeen, st: t.status }));
}
export function gravar(L, now) { writeFileSync(`${ARQ()}.tmp`, JSON.stringify({ at: now, moedas: L })); renameSync(`${ARQ()}.tmp`, ARQ()); }
// Lista parada há mais de 15 min não vale
export function ler(now) { try { const j = JSON.parse(readFileSync(ARQ(), 'utf8')); return now - j.at < H / 4 ? j.moedas || [] : []; } catch { return []; } }
