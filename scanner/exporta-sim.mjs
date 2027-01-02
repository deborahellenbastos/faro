// 06/12 (pedido da Kerah): exporta a simulação de tempo de entrada (simRes) e as compras automáticas das carteiras
// seguidas para sim-dados.json, publicado junto com o log.txt no ramo servidor-log (para o Claude analisar sem acesso ao
// servidor). Só dados de moedas: sem chaves, sem endereço da carteira, sem saldo e sem assinatura de transação.
// Não muda nenhuma regra de compra ou venda. Para desligar: FARO_EXPORTA_SIM=0 no ambiente do robô
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ARQ_AUTO } from './seguir-auto.mjs';
import { resumoForca } from './forca.mjs';
import { resumoProva } from './prova.mjs';

const r1 = (x) => (typeof x === 'number' && isFinite(x) ? +x.toFixed(6) : x ?? null);

// 10/12: resumo da aba Recém-lançadas (o laço dela não consegue escrever no log do robô): quantas moedas, quantas
// passaram pela qualidade de lançamento, quais viraram "Moeda boa" e os últimos motivos de reprovação
async function resumoNascimentos() {
  try {
    const { readFile: rf } = await import('node:fs/promises');
    const j = JSON.parse(await rf(path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'nascimentos.json'), 'utf8'));
    const ms = j.moedas || [], q = ms.filter((m) => m.qual);
    let boasHist = []; try { boasHist = JSON.parse(await rf(path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'moedas-boas.json'), 'utf8')); } catch { /* ainda sem aviso */ }
    return { at: j.at, moedas: ms.length, checadas: q.length, boasHist, erros: q.filter((m) => m.qual.erro).map((m) => m.qual.erro).slice(0, 5),
      boas: ms.filter((m) => m.boa).map((m) => ({ mint: m.mint, symbol: m.symbol, at: m.boa.at, mcap: m.mcap, buys5: m.buys5, sells5: m.sells5 })),
      reprovadas: q.filter((m) => !m.qual.ok && !m.qual.erro).slice(0, 15).map((m) => ({ symbol: m.symbol, motivo: m.qual.motivos?.[0] || null })) };
  } catch (e) { return { erro: e.message }; }
}
export function recebidas(state, mem = {}) { // entrada de moeda sem pagar (até 0,003 SOL, o aluguel da conta), a 1ª de cada uma
  const R = new Map(); for (const o of state?.wallet?.ops || []) if (o.mint && o.tokens > 0 && Math.abs(o.sol || 0) <= 0.003 && !(R.get(o.mint)?.at <= o.at)) R.set(o.mint, { mint: o.mint, at: o.at });
  for (const [m, at] of Object.entries(mem.migalha || {})) if (!R.has(m)) R.set(m, { mint: m, at });
  return [...R.values()].map((x) => ({ ...x, symbol: state?.tokens?.[x.mint]?.symbol || null })).sort((a, b) => a.at - b.at);
}
// 01/01/2027 15:40: o que cada recebida fez nas 6 h seguintes, se ela tivesse comprado 2 min depois de chegar. Só mede; até 6 moedas por vez, guarda em recebidas.json
export function contaRecebida(c, at, { sairCom, J }) {
  const fim = at + 6 * 3600000, v = c.filter((x) => x[0] >= at - 5 * 60000 && x[0] <= fim), i = v.findIndex((x) => x[0] >= at + 60000), e = v[i]; if (!e) return { semVelas: true };
  const ent = e[4] * 1.01, t = e[0] + 60000, D = v.slice(i + 1), topo = Math.max(ent, ...D.map((x) => x[2])), k = D.findIndex((x) => x[2] === topo), f = (S, stop) => +sairCom(c, ent, t, S, { ...J, stop }, fim).r.toFixed(0);
  return { mcap: Math.round(e[4] * 1e9), vol5: Math.round(v.slice(0, i + 1).reduce((a, x) => a + (x[0] > e[0] - 5 * 60000 ? x[5] : 0), 0)), topo: Math.round((topo / ent - 1) * 100), antes: Math.round((Math.min(ent, ...D.slice(0, Math.max(0, k)).map((x) => x[3])) / ent - 1) * 100), fim: D.length ? Math.round((D[D.length - 1][4] / ent - 1) * 100) : -100, hoje: f({ liga: 30, dist: 25, min: 5 }, 15), m30: f({ liga: 100, dist: 25, min: 5 }, 30), sem: f({ liga: 100, dist: 25, min: 5 }, 100) };
}
async function medirRecebidas(L) {
  try {
    const arq = path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'recebidas.json'); let G = {}; try { G = JSON.parse(await readFile(arq, 'utf8')); } catch { /* primeira vez */ }
    const M = await import('./meu-jeito.mjs'); let n = 0;
    for (const x of L) { const g = G[x.mint]; if ((g && g.ate >= x.at + 6 * 3600000) || (g && Date.now() - g.ate < 15 * 60000) || n >= 6 || Date.now() - x.at < 5 * 60000) continue; n++; const ate = Math.min(Date.now(), x.at + 6 * 3600000 + 60000);
      try { const q = await fetch(`https://datapi.jup.ag/v2/charts/${x.mint}?interval=1_MINUTE&to=${ate}&candles=400&type=price&quote=usd`, { signal: AbortSignal.timeout(6000) }); if (!q.ok) break; G[x.mint] = { ate, ...contaRecebida(((await q.json())?.candles || []).map((c) => [c.time * 1000, +c.open, +c.high, +c.low, +c.close, +c.volume || 0]), x.at, M) }; } catch { break; } }
    if (n) await writeFile(arq, JSON.stringify(G)); return L.map((x) => ({ ...x, ...(G[x.mint] || {}) }));
  } catch { return L; }
}
export async function montarSimDados(state) {
  let auto = {};
  try { auto = JSON.parse(await readFile(ARQ_AUTO, 'utf8')); } catch { /* sem arquivo ainda */ }
  let mem = {};
  try { mem = JSON.parse(await readFile('/tmp/faro-vigia.json', 'utf8')); } catch { /* vigia sem memória */ }
  const compras = (auto.compras || []).map(({ sig, carteiraEnd, ...c }) => c);
  const mints = new Set(compras.map((c) => c.mint));
  const ops = (state?.wallet?.ops || []).filter((o) => mints.has(o.mint))
    .map((o) => ({ mint: o.mint, at: o.at, tokens: r1(o.tokens), sol: r1(o.sol), solUsd: r1(o.solUsd) }));
  const vendasVigia = Object.fromEntries(Object.entries(mem.sold || {}).filter(([m]) => mints.has(m))
    .map(([m, v]) => [m, { ok: v.ok ?? null, at: v.at, why: v.why, kind: v.kind, outSol: r1(v.outSol), skipped: !!v.skipped, nada: !!v.nada }]));
  const moedas = {};
  for (const m of new Set([...mints, ...(auto.simRes || []).map((r) => r.mint)])) {
    const t = state?.tokens?.[m]; if (!t) continue;
    moedas[m] = { symbol: t.symbol, score: t.score ?? null, raioxNota: t.raiox?.nota ?? null, raioxTop: t.raiox?.top ?? null,
      criada: t.pairCreatedAt || t.createdAt || t.criada || null, mcap: t.mcap ?? t.marketCap ?? null, status: t.status || null };
  }
  // 06/12 (Kerah): desempenho de cada carteira seguida, pelas compras e vendas que o robô viu (t.seguidaEv de cada moeda).
  // Endereço encurtado; só o que a carteira pôs e tirou em SOL em cada moeda
  const curtoEnd = (e) => (e ? `${e.slice(0, 4)}...${e.slice(-4)}` : null);
  const carteiras = {};
  for (const [e, w] of Object.entries(state?.seguir || {})) carteiras[curtoEnd(e)] = { apelido: w.apelido || null, moedas: [] };
  for (const t of Object.values(state?.tokens || {})) {
    const porCart = {};
    for (const ev of t.seguidaEv || []) {
      const k = curtoEnd(ev.carteira); const m = (porCart[k] ||= { mint: t.mint, symbol: t.symbol || null, solIn: 0, solOut: 0, nC: 0, nV: 0, primeira: null, ultima: null });
      if (ev.tipo === 'compra') { m.solIn += ev.sol || 0; m.nC++; } else if (ev.tipo === 'venda') { m.solOut += ev.sol || 0; m.nV++; }
      m.primeira = Math.min(m.primeira ?? ev.at, ev.at); m.ultima = Math.max(m.ultima ?? ev.at, ev.at);
      if (!carteiras[k]) carteiras[k] = { apelido: ev.apelido || null, moedas: [] };
    }
    for (const [k, m] of Object.entries(porCart)) carteiras[k].moedas.push({ ...m, solIn: r1(m.solIn), solOut: r1(m.solOut), mcap: t.mcap ?? t.marketCap ?? null, status: t.status || null });
  }
  const ultSolUsd = [...(state?.wallet?.ops || [])].reverse().find((o) => o.solUsd > 0)?.solUsd ?? null;
  return {
    geradoEm: new Date().toISOString(), solUsd: ultSolUsd,
    simRes: auto.simRes || [], simAbertas: Object.keys(auto.simTempo || {}).length,
    compras, tentativasFalhas: (auto.tentativas || []).map(({ sig, carteiraEnd, ...c }) => c),
    sair: auto.sair || {}, ops, vendasVigia, moedas, carteiras,
    nascimentos: await resumoNascimentos(),
    // 01/01/2027 15:22 (Kerah, LM): moedas que caíram de graça na carteira, para medir o que cada uma fez depois. Só a moeda e a hora
    recebidas: await medirRecebidas(recebidas(state, mem)),
    // 19/12 02:20 (Kerah: "vou ficar curiosa de manhã pra saber quantos devs e suas moedas a gente baniu"): registro dos bans
    // (devs-bloqueados-auto.json: dev, envolvidos, moeda, funil/motivo, hora) e das moedas barradas (devs-bloqueados-log.json)
    bans: await (async () => { try {
      const dir = process.env.FARO_PUSH_DIR || '/var/lib/faro'; // mesmo lugar que bloqueio.mjs grava
      const ler = async (n) => { try { return JSON.parse(await readFile(path.join(dir, n), 'utf8')); } catch { return null; } };
      const auto = (await ler('devs-bloqueados-auto.json')) || {}, lg = (await ler('devs-bloqueados-log.json')) || {};
      const cr = auto.creators || {}, env = auto.envolvidos || {}, mi = auto.mints || {}, barr = Array.isArray(lg.moedas) ? lg.moedas : [];
      const conta = (o) => Object.values(o).reduce((m, x) => { const k = x?.papel || x?.funil || '?'; m[k] = (m[k] || 0) + 1; return m; }, {});
      return {
        resumo: { devs: Object.keys(cr).length, envolvidos: Object.keys(env).length, envolvidosPorPapel: conta(env), moedasBanidas: Object.keys(mi).length, moedasBarradas: new Set(barr.map((x) => x.mint)).size },
        devs: cr, envolvidos: env, moedas: mi, barradas: barr.slice(-3000),
      };
    } catch { return null; } })(),
    raioxHist: state?.rxHist || {}, // 11/12: retratos do raio-x das moedas do Radar e da carteira, com máxima e mínima depois
    sinais: (state?.sinaisBoa || []).filter((e) => Date.now() - e.at <= 7 * 86400000), // 10/12: sinais de entrada (Boa entrada) e de saída, com máxima e mínima depois
    distribuidoras: await (async () => { try { const { ARQ_DISTRIB } = await import('./distribuidora.mjs'); return JSON.parse(await readFile(ARQ_DISTRIB, 'utf8')); } catch { return null; } })(),
    top100: await (async () => { try { return JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'top100.json'), 'utf8')); } catch { return null; } })(), // 14/12: top 100 de traders por moeda (planilha)
    testeBase: await (async () => { try { return JSON.parse(await readFile(path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'teste-base.json'), 'utf8')); } catch { return null; } })(), // 14/12: teste da Base firme e das checagens de força
    meuJeito: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito.json'), 'utf8')); return x; } catch { return null; } })(), // 30/12: teste do jeito dela (scanner/meu-jeito.mjs)
    meuJeito2: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito2.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito3: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito3.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito4: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito4.json'), 'utf8')); return x; } catch { return null; } })(),
    sombra: await (async () => { try { return JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'sombra.json'), 'utf8')); } catch { return null; } })(),
    meuJeito5: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito5.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito6: await (async () => { try { const { moedas, R, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito6.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito7: await (async () => { try { const { moedas, R, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito7.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito8: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito8.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito9: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito9.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito10: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito10.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito11: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito11.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito12: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito12.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito13: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito13.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito14: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito14.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito15: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito15.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito16: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito16.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito17: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito17.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito18: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito18.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito19: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito19.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito20: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito20.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito21: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito21.json'), 'utf8')); return x; } catch { return null; } })(),
    meuJeito22: await (async () => { try { const { moedas, ...x } = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'meu-jeito22.json'), 'utf8')); return x; } catch { return null; } })(),
    estudoEntradas: await (async () => { try { const x = JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'estudo-entradas.json'), 'utf8')); return { at: x.at, pronto: x.pronto, padroes: x.padroes, S: x.S, R: (x.R || []).filter((c) => c.v?.e).map((c) => [c.m, c.dia, c.v.e]) }; } catch { return null; } })(),
    estudoBaleias: await (async () => { try { const B = await import('./estudo-baleias.mjs'); return B.resumo(JSON.parse(await readFile(B.ARQ(), 'utf8'))); } catch { return null; } })(), // 02/01 00:12
    sir: await (async () => { try { return JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'sir.json'), 'utf8')); } catch { return null; } })(), // 01/01 16:11: moedas do sir.computer
    despejo: await (async () => { try { return JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'despejo.json'), 'utf8')); } catch { return null; } })(), // 01/01 18:12: peso da carteira de despejo por %
    envolvidosAlerta: await (async () => { try { return JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'envolvidos-alerta.json'), 'utf8')).moedas; } catch { return null; } })(),
    despertar: await (async () => { try { return JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'despertar.json'), 'utf8')); } catch { return null; } })(),
    custoReal: await (async () => { try { return JSON.parse(await readFile(path.join(process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro', 'custo-real.json'), 'utf8')); } catch { return null; } })(),
    onda: await (async () => { try { const x = JSON.parse(await readFile(path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'onda.json'), 'utf8')); return { ...x, compras: (x.compras || []).map(({ sig, ...c }) => c) }; } catch { return null; } })(), // 01/01 16:42: teste da onda, sem assinatura
    farejadora: await (async () => { try { return JSON.parse(await readFile(new URL('../docs/farejadora.json', import.meta.url), 'utf8')); } catch { return null; } })(), // 30/12: farejadoras
    prova: await resumoProva().catch(() => null), // 13/12: carteiras em prova (🧪), cópia simulada (scanner/prova.mjs)
    forca: await resumoForca().catch(() => null), // 13/12: sinal de força depois dos 15 min (scanner/forca.mjs)
    dexDiario: state?.dexDiario ? (({ carteirasVistas, moedasVistas, ...x }) => x)(state.dexDiario) : null, // análise diária de carteiras (Dexploit)
    simVida: state?.simVida ? { ...state.simVida, lista: (state.simVida.lista || []).map(({ spark, ...x }) => x) } : null,
  };
}

// 07/12 18:45 (Kerah): o arquivo da simulação (sim-arquivo/*.jsonl.gz, um por dia) vai para o ramo sim-arquivo do
// GitHub a cada 6 h. Fica guardado fora do servidor e dá para baixar e analisar os dias todos juntos
export async function exportarArquivoSim({ root, estadoDir, dirArquivo, log = console.log } = {}) {
  if (process.env.GITHUB_ACTIONS || process.env.FARO_EXPORTA_SIM === '0') return;
  const marca = path.join(estadoDir, 'sim-arquivo.at');
  try { if (Date.now() - Number(await readFile(marca, 'utf8')) < 6 * 3600000) return; } catch { /* primeira vez */ }
  try {
    const nomes = (await readdir(dirArquivo)).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl\.gz$/.test(n)).sort();
    if (!nomes.length) return;
    const git = (args, input) => execFileSync('git', args, { cwd: root, input, maxBuffer: 64 * 1024 * 1024 }).toString().trim();
    const linhas = nomes.map((n) => `100644 blob ${git(['hash-object', '-w', path.join(dirArquivo, n)])}\t${n}`);
    const tree = git(['mktree'], linhas.join('\n') + '\n');
    const commit = git(['commit-tree', tree, '-m', `Arquivo da simulação ${new Date().toISOString()} (${nomes.length} dias)`]);
    git(['push', '-q', '-f', 'origin', `${commit}:refs/heads/sim-arquivo`]);
    await writeFile(marca, String(Date.now()));
    log(`Arquivo da simulação publicado no ramo sim-arquivo (${nomes.length} dias)`);
  } catch (e) { log(`Arquivo da simulação: não consegui publicar (${e.message.split('\n')[0]})`); }
}

// 01/01/2027: o resumo do perfil Kerah (scanner/perfil-publico.mjs) no ramo perfil-kerah, a cada 4 min ou mais
export async function exportarPerfil({ root, estadoDir, log = console.log } = {}) {
  if (process.env.GITHUB_ACTIONS || process.env.FARO_LAB || process.env.FARO_EXPORTA_SIM === '0') return;
  const marca = path.join(estadoDir, 'perfil-publico.at'), ler = async (a) => { try { return JSON.parse(await readFile(a, 'utf8')); } catch { return null; } };
  try { if (Date.now() - Number(await readFile(marca, 'utf8')) < 4 * 60000) return; } catch { /* primeira vez */ }
  try {
    if ((await ler(path.join(root, 'config.json')))?.perfilPublico === false) return; const { resumoPublico } = await import('./perfil-publico.mjs'), { ARQ } = await import('./jeito.mjs');
    const E = await ler(ARQ()); if (!E?.compras) return; const R = resumoPublico(E, await ler(process.env.FARO_JEITO || path.join(root, 'docs', 'jeito.json')));
    const git = (args, input) => execFileSync('git', args, { cwd: root, input, maxBuffer: 16 * 1024 * 1024 }).toString().trim(), blob = git(['hash-object', '-w', '--stdin'], JSON.stringify(R, null, 1));
    git(['push', '-q', '-f', 'origin', `${git(['commit-tree', git(['mktree'], `100644 blob ${blob}\tperfil-kerah.json\n`), '-m', `Perfil Kerah ${R.gerado}`])}:refs/heads/perfil-kerah`]); await writeFile(marca, String(Date.now()));
  } catch (e) { log(`Resumo do perfil: não consegui publicar (${e.message.split('\n')[0]})`); }
}

// Publica no ramo servidor-log: mantém o log.txt que já está lá e põe/atualiza o sim-dados.json
export async function exportarSimDados(state, { root, estadoDir, log = console.log } = {}) {
  if (process.env.GITHUB_ACTIONS || process.env.FARO_EXPORTA_SIM === '0') return;
  const marca = path.join(estadoDir, 'sim-dados.at');
  try { if (Date.now() - Number(await readFile(marca, 'utf8')) < 4 * 60000) return; } catch { /* primeira vez */ }
  try {
    const dados = await montarSimDados(state);
    const arq = path.join(estadoDir, 'sim-dados.json');
    await writeFile(arq, JSON.stringify(dados));
    const git = (args, input) => execFileSync('git', args, { cwd: root, input, maxBuffer: 64 * 1024 * 1024 }).toString().trim();
    const linhas = [`100644 blob ${git(['hash-object', '-w', arq])}\tsim-dados.json`];
    try {
      git(['fetch', '-q', '--depth=1', 'origin', 'servidor-log']);
      const logBlob = git(['rev-parse', 'FETCH_HEAD:log.txt']);
      if (logBlob) linhas.push(`100644 blob ${logBlob}\tlog.txt`);
    } catch { /* ramo ainda sem log */ }
    const tree = git(['mktree'], linhas.sort((a, b) => a.split('\t')[1].localeCompare(b.split('\t')[1])).join('\n') + '\n');
    const commit = git(['commit-tree', tree, '-m', `Dados da simulação ${dados.geradoEm}`]);
    git(['push', '-q', '-f', 'origin', `${commit}:refs/heads/servidor-log`]);
    await writeFile(marca, String(Date.now()));
    log(`Exportei a simulação para o servidor-log: ${dados.simRes.length} moedas simuladas, ${dados.compras.length} compras automáticas`);
  } catch (e) { log(`Exportar simulação: falhou (${e.message.split('\n')[0]})`); }
}
