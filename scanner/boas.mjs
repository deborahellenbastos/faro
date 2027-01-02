// 01/01/2027 11:19 (Kerah: "faça o robô ficar acompanhando mais as moedas que estão como Seguras ou alertas leves e continuam se movimentando [...] pegar aqueles picos e reentradas
// das tops do dia. A gente esquece de aproveitar melhor as raridades, que são essas boas"). Antes a moeda comprada por uma seguida saía da fila 2 h depois da compra dela.
// As boas do dia saem do Ranking (24 h, números da Jupiter a cada 1 a 5 min) e ficam na fila do perfil Kerah enquanto tiverem movimento. Só acompanha: quem decide a compra são
// as mesmas regras de sempre (dev, cópia, 60% do topo, idade de até 6 h, 25 compras em 5 min, 2ª verde). A 1ª compra que vier daqui é de US$ 1, como foi na Análise.
import { readFileSync } from 'node:fs'; import path from 'node:path';
// 02/01/2027 08:42 (Kerah: "Pode ser"): mcap mínimo de US$ 20 mil para 10 mil. Nas compras de verdade, de 10 a 15 mil deu +2,2% (23) e de 15 a 30 mil +12,5% (22)
export const B = { idadeMinMin: 60, idadeMaxH: 24, mcapMin: 10000, donosMin: 300, devMax: 5, top10Max: 30, quedaMax: 60, compras5: 10, volH1: 3000, giroMax: 40, max: 60 };
// f = ficha do Ranking. Fora: reprovada, suspeita, sem plataforma de lançamento, dev ou 10 maiores com muito, e volume de robô (na última hora girou mais de 40 vezes a liquidez)
export function ehBoa(f, now, c = B) {
  const id = f.c > 0 ? (now - f.c) / 60000 : 0; return !!f.m && f.st !== 'reprovada' && f.lp === 1 && !f.sus && id >= c.idadeMinMin && id <= c.idadeMaxH * 60 && f.mc >= c.mcapMin && f.h >= c.donosMin && (f.dv || 0) <= c.devMax && (f.t10 || 0) <= c.top10Max && !(f.q > c.quedaMax)
    && (f.b?.[0] || 0) >= c.compras5 && (f.v?.[1] || 0) >= c.volH1 && !(f.lq > 0 && f.v[1] / f.lq > c.giroMax);
}
export const escolher = (L, now, c = B) => (L || []).filter((f) => ehBoa(f, now, c)).sort((a, b) => b.v[0] - a.v[0]).slice(0, c.max).map((f) => f.m);
export function ler(now, arq = process.env.FARO_RANKING || path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'docs', 'ranking.json')) { try { const j = JSON.parse(readFileSync(arq, 'utf8')); return now - j.at < 15 * 60000 ? escolher(j.moedas, now) : []; } catch { return []; } } // parado há mais de 15 min não vale
