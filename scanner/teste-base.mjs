// 14/12 (pedido da Kerah): teste com gráficos reais, sem mexer em nenhuma regra do robô.
// Pergunta 1: o sinal "Base firme rompendo" (moeda que corrigiu pouco, ficou de lado sem fundo novo e rompe com volume)
// teria pego a ZkyLab? Quanto daria com as checagens de força (30 min e 45 min) e sem elas?
// Pergunta 2: em todo rompimento com volume (formato da SI), as checagens de força separam os que seguem subindo dos que morrem?
// Só lê velas de 5 min da Jupiter e grava o resultado em teste-base.json (vai para o log pelo exporta-sim). Roda uma vez.
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const ARQ = path.join(DIR, 'teste-base.json');
const CUSTO = 4; // % de taxas e derrapagem por operação
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));

async function velas(mint) {
  for (let t = 0; t < 3; t++) {
    try {
      const r = await fetch(`https://datapi.jup.ag/v2/charts/${mint}?interval=5_MINUTE&to=${Date.now()}&candles=400&type=price&quote=usd`, { signal: AbortSignal.timeout(15000) });
      if (r.status === 429) { await dorme(5000); continue; }
      if (!r.ok) return null;
      return ((await r.json())?.candles || []).map((c) => ({ t: c.time * 1000, o: +c.open, h: +c.high, l: +c.low, c: +c.close, v: +c.volume || 0 }))
        .filter((c) => [c.o, c.h, c.l, c.c].every((x) => Number.isFinite(x) && x > 0)).sort((a, b) => a.t - b.t);
    } catch { await dorme(2000); }
  }
  return null;
}

// As 4 checagens de força nas W velas antes do rompimento (índice i). Devolve os motivos de reprovação
export function forca(v, i, W) {
  const win = v.slice(i - W, i); const mot = [];
  if (win.length < W) return ['pouco gráfico'];
  const corpo = (x) => Math.abs(x.c - x.o);
  const verdes = win.filter((x) => x.c >= x.o), verm = win.filter((x) => x.c < x.o);
  const media = (a) => a.reduce((s, x) => s + corpo(x), 0) / (a.length || 1);
  const maxV = Math.max(0, ...verdes.map(corpo)), maxR = Math.max(0, ...verm.map(corpo));
  if (!verdes.length) mot.push('sem vela verde');
  else if (verm.length && (media(verm) > 0.7 * media(verdes) || maxR > maxV)) mot.push('vermelhas grandes');
  const vols = v.slice(i - 4, i + 1).map((x) => x.v); let sobe = 0;
  for (let k = 1; k < vols.length; k++) if (vols[k] > vols[k - 1]) sobe++;
  const soma = (a) => a.reduce((p, x) => p + x.v, 0), agora = soma(v.slice(i - 3, i + 1)), antes = soma(v.slice(Math.max(0, i - 8), i - 3));
  if (sobe < 2 || agora < 1.5 * antes) mot.push('volume sem escada');
  for (let k = 2; k < win.length; k++) {
    const tres = [win[k - 2], win[k - 1], win[k]];
    if (tres.every((x) => x.h - Math.max(x.o, x.c) > corpo(x)) && tres[1].h < tres[0].h && tres[2].h < tres[1].h) { mot.push('pavios de recuo'); break; }
  }
  const meio = Math.floor(W / 2);
  if (Math.min(...win.slice(meio).map((x) => x.l)) < Math.min(...win.slice(0, meio).map((x) => x.l)) * 0.99) mot.push('fundos descendo');
  return mot;
}

// Simula a entrada no fechamento da vela i: stop fixo, stop móvel de 25% depois de +15%, limite em velas
function simula(v, i, stop, limite) {
  const ent = v[i].c; let pico = ent;
  for (let k = i + 1; k < v.length && k <= i + limite; k++) {
    const x = v[k];
    if (x.l <= stop) return { pct: (stop / ent - 1) * 100 - CUSTO, saida: 'stop', min: (k - i) * 5, max: (pico / ent - 1) * 100 };
    pico = Math.max(pico, x.h);
    if (pico >= ent * 1.15 && x.c <= pico * 0.75) return { pct: (x.c / ent - 1) * 100 - CUSTO, saida: 'stop móvel', min: (k - i) * 5, max: (pico / ent - 1) * 100 };
  }
  const k = Math.min(v.length - 1, i + limite);
  return { pct: (v[k].c / ent - 1) * 100 - CUSTO, saida: k === i + limite ? 'tempo' : 'ainda aberta', min: (k - i) * 5, max: (pico / ent - 1) * 100 };
}

const BASE = 36; // 3 h de base em velas de 5 min
// modo 'fib' (ideia da Kerah, caso NostrFace): a correção pode durar horas, desde que não passe de 61,8% da perna de alta;
// a base exigida é só a última 1 h sem fundo novo. Vigia de até 24 h depois do nascimento
export function baseFirme(v, W, modo = 'base') {
  const B = modo === 'fib' ? 12 : BASE;
  for (let i = 8; i < v.length; i++) {
    if (modo === 'fib' && v[i].t - v[0].t > 24 * 3600000) break;
    let ib = i; while (ib > 0 && v[ib - 1].t >= v[i].t - B * 300000) ib--; // início da base pelo relógio
    if (ib < 1 || i - ib < 8 || v[i].t - v[0].t < B * 300000 + 3600000) continue;
    const antes = v.slice(0, ib);
    let iTopo = 0; antes.forEach((x, k) => { if (x.h > antes[iTopo].h) iTopo = k; });
    const topo = antes[iTopo].h;
    const fundo = Math.min(...v.slice(iTopo, i).map((x) => x.l));
    if (modo === 'fib') { const piso = Math.min(...antes.slice(0, iTopo + 1).map((x) => x.l)); if (fundo < topo - 0.618 * (topo - piso)) continue; }
    else if (fundo / topo - 1 < -0.35) continue; // corrigiu fundo demais: não é base firme
    const base = v.slice(ib, i); const meio = Math.floor(base.length / 2);
    const f1 = Math.min(...base.slice(0, meio).map((x) => x.l)), f2 = Math.min(...base.slice(meio).map((x) => x.l));
    if (f2 < f1 * 0.97) continue; // fundo novo na base
    const alto = Math.max(...base.map((x) => x.h)), volMed = base.reduce((s, x) => s + x.v, 0) / B; // média por 5 min do relógio (sem negócio conta como 0)
    const x = v[i];
    if (!(x.c > alto * 1.03 && x.v >= 2 * volMed && x.v >= 800)) continue;
    const mot = W ? forca(v, i, W) : [];
    if (mot.length) return { barrada: true, at: x.t, motivos: mot };
    return { at: x.t, corrMax: Math.round((fundo / topo - 1) * 100), ...simula(v, i, Math.min(f1, f2) * 0.95, 72) };
  }
  return null;
}

// Todos os rompimentos com volume (máxima da última 1 h + 3%, volume 2× a média): passa ou não na força, e como foi depois
export function rompimentos(v, W) {
  const out = []; let ultimo = -99;
  for (let i = 12 + W; i < v.length - 1; i++) {
    if (i - ultimo < 12) continue;
    const ant = v.slice(i - 12, i); const alto = Math.max(...ant.map((x) => x.h)), volMed = ant.reduce((s, x) => s + x.v, 0) / 12;
    const x = v[i]; if (!(x.c > alto * 1.03 && x.v >= 2 * volMed && x.v >= 800)) continue;
    ultimo = i;
    out.push({ at: x.t, passa: !forca(v, i, W).length, motivos: forca(v, i, W), ...simula(v, i, x.c * 0.85, 24) });
  }
  return out;
}

const resumo = (a) => { const n = a.length; if (!n) return { n: 0 }; const s = a.map((x) => x.pct).sort((p, q) => p - q);
  return { n, mediaPct: +(s.reduce((p, q) => p + q, 0) / n).toFixed(1), medianaPct: +s[Math.floor(n / 2)].toFixed(1), ganharam: a.filter((x) => x.pct > 0).length,
    us1: +a.reduce((p, x) => p + x.pct / 100, 0).toFixed(2), us2: +a.reduce((p, x) => p + 2 * x.pct / 100, 0).toFixed(2) }; };

async function main() {
  const stamp = process.argv[2] || new Date().toISOString();
  const { fixos, resto } = JSON.parse(await readFile(path.join(AQUI, 'teste-base-mints.json'), 'utf8'));
  const lista = [...fixos.map((x) => [...x, true]), ...resto.map((x) => [...x, false])];
  const res = { stamp, inicio: new Date().toISOString(), moedas: 0, semVelas: 0, base: { sem: [], f30: [], f45: [], fibSem: [], fib30: [] }, barradas: { f30: [], f45: [], fib30: [] }, romp: { f30: [], f45: [] }, destaque: {} };
  for (const [mint, sym, fixo] of lista) {
    const v = await velas(mint); await dorme(2500);
    if (!v || v.length < 30) { res.semVelas++; (res.semVelasEx ||= []).length < 10 && res.semVelasEx.push(`${sym}: ${v ? v.length + ' velas' : 'sem resposta'}`); continue; }
    res.moedas++;
    for (const [k, W, modo] of [['sem', 0], ['f30', 6], ['f45', 9], ['fibSem', 0, 'fib'], ['fib30', 6, 'fib']]) {
      const b = baseFirme(v, W, modo);
      if (b?.barrada) res.barradas[k].push({ sym, mint, ...b });
      else if (b) res.base[k].push({ sym, mint, ...b });
    }
    for (const [k, W] of [['f30', 6], ['f45', 9]]) for (const r of rompimentos(v, W)) res.romp[k].push({ sym, fixo, ...r });
    if (fixo) res.destaque[`${sym} ${mint.slice(0, 4)}`] = { velas: v.length, de: v[0].t, base30: res.base.f30.find((x) => x.mint === mint) || res.barradas.f30.find((x) => x.mint === mint) || null,
      fib30: res.base.fib30.find((x) => x.mint === mint) || res.barradas.fib30.find((x) => x.mint === mint) || null,
      romp30: rompimentos(v, 6).map((r) => ({ at: r.at, passa: r.passa, motivos: r.motivos, pct: +r.pct.toFixed(1), max: +r.max.toFixed(0) })) };
  }
  res.resumo = {
    base: Object.fromEntries(Object.entries(res.base).map(([k, a]) => [k, resumo(a)])),
    rompPassa: Object.fromEntries(Object.entries(res.romp).map(([k, a]) => [k, resumo(a.filter((x) => x.passa))])),
    rompBarrado: Object.fromEntries(Object.entries(res.romp).map(([k, a]) => [k, resumo(a.filter((x) => !x.passa))])),
  };
  // efeito de cada checagem sozinha: resultado dos rompimentos reprovados por ela x aprovados por ela
  res.resumo.porChecagem = {};
  for (const m of ['vermelhas grandes', 'volume sem escada', 'pavios de recuo', 'fundos descendo']) {
    const a = res.romp.f30; res.resumo.porChecagem[m] = { reprova: resumo(a.filter((x) => x.motivos.includes(m))), aprova: resumo(a.filter((x) => !x.motivos.includes(m))) };
  }
  for (const k of ['f30', 'f45']) res.romp[k] = res.romp[k].filter((x) => x.fixo).concat(res.romp[k].filter((x) => !x.fixo).slice(0, 40)); // log enxuto
  res.fim = new Date().toISOString();
  const tmp = `${ARQ}.tmp`; await writeFile(tmp, JSON.stringify(res)); await rename(tmp, ARQ);
  console.log(`[teste base] ${res.moedas} moedas, base firme sem/30/45: ${res.base.sem.length}/${res.base.f30.length}/${res.base.f45.length}`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main().catch((e) => console.log(`[teste base] erro: ${e.message}`));
