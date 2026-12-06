// 06/12 (pedido da Kerah): exporta a simulação de tempo de entrada (simRes) e as compras automáticas das carteiras
// seguidas para sim-dados.json, publicado junto com o log.txt no ramo servidor-log (para o Claude analisar sem acesso ao
// servidor). Só dados de moedas: sem chaves, sem endereço da carteira, sem saldo e sem assinatura de transação.
// Não muda nenhuma regra de compra ou venda. Para desligar: FARO_EXPORTA_SIM=0 no ambiente do robô
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ARQ_AUTO } from './seguir-auto.mjs';

const r1 = (x) => (typeof x === 'number' && isFinite(x) ? +x.toFixed(6) : x ?? null);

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
  const ultSolUsd = [...(state?.wallet?.ops || [])].reverse().find((o) => o.solUsd > 0)?.solUsd ?? null;
  return {
    geradoEm: new Date().toISOString(), solUsd: ultSolUsd,
    simRes: auto.simRes || [], simAbertas: Object.keys(auto.simTempo || {}).length,
    compras, tentativasFalhas: (auto.tentativas || []).map(({ sig, carteiraEnd, ...c }) => c),
    sair: auto.sair || {}, ops, vendasVigia, moedas,
  };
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
