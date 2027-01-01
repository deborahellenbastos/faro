// 01/01/2027 17:49 (Kerah, LORD: "o aviso de Sair não tá sendo analisado assim que aparece"): a rodada (1 a 2 min) anota aqui cada aviso das moedas da carteira no instante em que ele nasce
// (alertas, nota dos donos e Saia), e a vigia lê a cada 2 s. Antes ela só via a nota e os alertas quando reiniciava, até 1 min depois
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'; import path from 'node:path';
const DIR = () => process.env.FARO_PUSH_DIR || '/var/lib/faro', ARQ = () => path.join(DIR(), 'avisos-vivo.json');
export const ler = () => { try { return JSON.parse(readFileSync(ARQ(), 'utf8')); } catch { return {}; } };
export function anotar(t, now = Date.now()) {
  if (!t?.held || process.env.GITHUB_ACTIONS) return false; const J = ler(); for (const [m, x] of Object.entries(J)) if (now - x.at > 15 * 60000) delete J[m];
  J[t.mint] = { at: now, ...(t.safety ? { safety: t.safety } : {}), ...(t.raiox ? { raiox: t.raiox } : {}), ...(t.sinal ? { sinal: t.sinal } : {}) };
  try { mkdirSync(DIR(), { recursive: true }); const a = `${ARQ()}.${process.pid}.tmp`; writeFileSync(a, JSON.stringify(J)); renameSync(a, ARQ()); return true; } catch { return false; }
}
// Põe nas moedas da vigia o que chegou de novo. compraDe(t) = hora da compra: aviso de antes dela não entra. Devolve as que mudaram
export function juntar(held, J, compraDe = () => 0) { const out = []; for (const t of held) { const v = J[t.mint]; if (!v || v.at <= (t.vivoAt || 0) || v.at < compraDe(t)) continue; t.vivoAt = v.at; if (v.safety) t.safety = v.safety; if (v.raiox) t.raiox = v.raiox; if (v.sinal) t.sinal = v.sinal; out.push(t); } return out; }
// Carteira de despejo que não é só da ECHO, lida pela rodada ou pela própria vigia, com a moeda já na carteira. Devolve o texto ou null
export function miao(t, visto, compra, vende) { if (visto && visto.at >= compra) return visto.msg; const a = (t.safety?.alerts || []).find((x) => x.id === 'lista-negra' && vende(x.msg)); return a && (a.at || 0) >= compra ? a.msg : null; } // o que já estava antes da compra é visto pela própria vigia
