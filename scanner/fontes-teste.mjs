// 31/12 23:57 (Kerah: "testar comprar moedas delas, seguindo meus parâmetros, lá no Kerah" e "deixa fácil de mudar e voltar com as outras"): de onde vêm as moedas do perfil Kerah.
// 'teste' = só moedas que as carteiras de config meuJeito.teste compraram, com valor fixo e um número máximo de compras (acabou, fica parado). 'todas' = o normal dela.
// O botão do painel grava kerah-fontes.json. Não liga nem desliga a compra, não muda filtro e não mexe na lista de seguidas. Escolher o teste de novo começa outra contagem.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'; import path from 'node:path';
const ARQ = () => path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'kerah-fontes.json');
export const lerModo = () => { try { const j = JSON.parse(readFileSync(ARQ(), 'utf8')); return ['teste', 'todas'].includes(j.modo) ? { modo: j.modo, at: j.at || 0 } : null; } catch { return null; } };
export function salvarModo(modo, at = Date.now()) {
  if (!['teste', 'todas'].includes(modo)) throw new Error('Escolha entre teste e todas'); const a = lerModo(); if (a?.modo === modo) return a; // tocar duas vezes não zera a contagem
  mkdirSync(path.dirname(ARQ()), { recursive: true }); const t = `${ARQ()}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify({ modo, at })); renameSync(t, ARQ()); return { modo, at };
}
// Devolve a configuração da volta: com o teste valendo, US$ fixo e c.teste preenchido. Sem botão tocado ainda, vale o config
export function aplicar(c, m = lerModo()) {
  const t = c.teste; if (!t?.carteiras?.length || !(t.usd > 0) || !(t.compras > 0) || (m ? m.modo !== 'teste' : t.ligado !== true)) return { ...c, teste: null, temTeste: t?.carteiras?.length ? t : null };
  return { ...c, usd: t.usd, usdAlto: 0, teste: { ...t, desde: m?.at || t.desde || 0 }, temTeste: t };
}
const end = (w) => w.endereco || w;
export const daTeste = (c, x) => !c.teste || (x?.quem || []).some((w) => c.teste.carteiras.some((y) => end(y) === w));
export const nomes = (t, quem) => t.carteiras.filter((y) => !quem || quem.includes(end(y))).map((y) => y.nome || end(y).slice(0, 4));
export const feitas = (E, c) => (c.teste ? (E.compras || []).filter((x) => x.ok && x.teste && x.at >= c.teste.desde) : []);
export const acabou = (E, c) => !!c.teste && feitas(E, c).length >= c.teste.compras;
export const conta = (L) => { const f = L.filter((x) => x.r != null); return { feitas: L.length, fechadas: f.length, lucro: f.filter((x) => x.r > 0).length, somaUsd: +f.reduce((s, x) => s + x.usd * x.r / 100, 0).toFixed(2) }; };
export const paraPainel = (E, c) => (c.temTeste ? { modo: c.teste ? 'teste' : 'todas', nomes: nomes(c.temTeste), usd: c.temTeste.usd, compras: c.temTeste.compras, ...conta(feitas(E, c)) } : null);
export const resultado = (E, c) => { const L = feitas(E, c), r = conta(L), d = (v) => `${v < 0 ? '-' : '+'}US$ ${Math.abs(v).toFixed(2).replace('.', ',')}`;
  const por = nomes(c.teste).map((n) => { const k = L.filter((x) => x.teste.includes(n) && x.r != null); return k.length ? `${n}: ${k.filter((x) => x.r > 0).length} de ${k.length}` : null; }).filter(Boolean);
  return `${r.lucro} de ${r.fechadas} no lucro, ${d(r.somaUsd)}.${por.length ? ` Por carteira: ${por.join(', ')}.` : ''} O robô parou de comprar. Para continuar, escolha "Todas" no perfil Kerah.`; };
