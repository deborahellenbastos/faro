// 30/12 21:30 (Kerah: "pode mudar só se for me garantir mais lucro no total"): refaz as compras DE VERDADE do perfil Kerah com outras folgas do stop móvel.
// Só conta, não compra nem vende. Mesma entrada (preço e hora reais), velas de 15 s da Jupiter, até 2 h depois. Se a regra ainda estaria com a moeda na hora da
// recompra real, essa recompra não conta para ela. Resultado em sombra.json (vai no sim-dados) e no registro: [sombra]
import { readFileSync, writeFileSync, renameSync } from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { SAIDAS, CORRE, sairCom, J } from './meu-jeito.mjs';
const EU = fileURLToPath(import.meta.url), MIN = 60000, H2 = 120 * MIN, DIR = () => process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ler = (a, d) => { try { return JSON.parse(readFileSync(a, 'utf8')); } catch { return d; } };
export function refazer(compras, velas, now = Date.now()) { // velas: { mint: [[ms, o, h, l, c, v], ...] }
  const L = compras.filter((x) => x.ok && x.r != null && !x.prova && x.px > 0).sort((a, b) => a.at - b.at), out = {}, por = [];
  for (const x of L) por.push({ s: x.symbol, vez: x.vez, at: x.at, real: x.r });
  for (const [id, S] of Object.entries({ ...SAIDAS, ...CORRE })) {
    const livre = {}, R = [];
    L.forEach((x, i) => { const c = velas[x.mint]; if (!c?.some((k) => k[0] >= x.at) || x.at < (livre[x.mint] || 0)) return;
      const fim = Math.min(now, x.at + H2), z = sairCom(c.filter((k) => k[0] < fim), x.px, x.at, S, J, fim); livre[x.mint] = z.at + MIN; por[i][id] = +z.r.toFixed(1); R.push({ r: z.r, usd: x.usd || 5 }); });
    out[id] = { n: R.length, lucro: R.filter((x) => x.r > 0).length, usd: +R.reduce((s, x) => s + x.usd * x.r / 100, 0).toFixed(2) };
  }
  return { at: now, real: { n: L.length, lucro: L.filter((x) => x.r > 0).length, usd: +L.reduce((s, x) => s + (x.usd || 5) * x.r / 100, 0).toFixed(2) }, S: out, por };
}
if (process.argv[2] === 'rodar' && process.argv[1] && EU === path.resolve(process.argv[1])) {
  const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [sombra] ${s}`);
  try {
    const compras = ler(path.join(DIR(), 'jeito.json'), {}).compras || [], G = ler(path.join(DIR(), 'sombra-velas.json'), {}), now = Date.now(), velas = {};
    for (const x of compras.filter((y) => y.ok && y.r != null && !y.prova)) {
      const k = `${x.mint}-${x.at}`, to = Math.min(now, x.at + H2);
      if (!G[k] || (!G[k].fim && now - G[k].em > 20 * MIN)) {
        const r = await fetch(`https://datapi.jup.ag/v2/charts/${x.mint}?interval=15_SECOND&to=${to}&candles=480&type=price&quote=usd`, { signal: AbortSignal.timeout(12000) }).catch(() => null);
        if (r?.ok) { const c = ((await r.json()).candles || []).map((q) => [q.time * 1000, +q.open, +q.high, +q.low, +q.close, +q.volume || 0]).filter((q) => q.every(Number.isFinite) && q[0] >= x.at - 15000); G[k] = { em: now, fim: now >= x.at + H2, c }; }
        await new Promise((s) => setTimeout(s, 1200));
      }
      if (G[k]) { const M = new Map((velas[x.mint] || []).map((q) => [q[0], q])); for (const q of G[k].c) M.set(q[0], q); velas[x.mint] = [...M.values()].sort((a, b) => a[0] - b[0]); }
    }
    const R = refazer(compras, velas, now), g = (a, o) => { writeFileSync(`${a}.tmp`, JSON.stringify(o)); renameSync(`${a}.tmp`, a); };
    g(path.join(DIR(), 'sombra-velas.json'), Object.fromEntries(Object.entries(G).slice(-300))); g(path.join(DIR(), 'sombra.json'), R);
    log(`${R.real.n} compras de verdade: US$ ${R.real.usd} (${R.real.lucro} no lucro). Refeitas: ${Object.entries(R.S).map(([k, v]) => `${k} US$ ${v.usd} (${v.lucro} de ${v.n})`).join('; ')}`);
  } catch (e) { log(`erro: ${e.message}`); }
}
