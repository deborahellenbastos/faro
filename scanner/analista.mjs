// 14/12 (pedido da Kerah): TRABALHADOR DE ANÁLISE, separado do laço ao vivo (etapa 1 dos "robôs por passo").
// Antes a análise do dev pela blockchain e a da rede de carteiras rodavam DENTRO do laço ao vivo (dezenas de consultas
// por moeda) e travavam a leitura das carteiras seguidas, que deveria ser a cada 15 s. Agora o sinal (scanner/forca.mjs)
// só pede: escreve o pedido na fila (fila-analise.json) e segue. Este processo lê a fila por prioridade, faz a análise
// no seu ritmo e grava o resultado em analises-forca.json; o sinal usa o resultado na leitura seguinte.
//   tipos: 'dev' (olharDev: lista negra, histórico, dev pela blockchain, família, escondidas, liquidez travada)
//          'rede' (raio-x dos 20 maiores donos: compra combinada, redes de insiders)
//   prioridade: maior primeiro; empate, o pedido mais antigo
// Sobe pela rodada (scanner/index.mjs), como o laço ao vivo. Para desligar: FARO_ANALISTA=0
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { olharDev, riscoRede, rpcRobo } from './forca.mjs';
import { raioXDados } from './api.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
export const ARQ_FILA = path.join(DIR, 'fila-analise.json');
export const ARQ_RES = path.join(DIR, 'analises-forca.json');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = (s) => console.log(`${new Date().toISOString().slice(11, 19)} [analista] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lerJson(arq, padrao) { try { return JSON.parse(await readFile(arq, 'utf8')); } catch { return padrao; } }
async function gravarJson(arq, j) { await mkdir(DIR, { recursive: true }); const tmp = `${arq}.${process.pid}.tmp`; await writeFile(tmp, JSON.stringify(j)); await rename(tmp, arq); }

async function umaVolta() {
  const fila = await lerJson(ARQ_FILA, { pedidos: {} });
  const res = await lerJson(ARQ_RES, {});
  const pend = Object.values(fila.pedidos || {}).filter((p) => !res[`${p.tipo}:${p.mint}`] || res[`${p.tipo}:${p.mint}`].at < p.pedidoAt)
    .sort((a, b) => (b.prio || 0) - (a.prio || 0) || a.pedidoAt - b.pedidoAt);
  if (!pend.length) return false;
  const p = pend[0];
  let cfg = {}; try { cfg = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8')); } catch { /* config padrão */ }
  const P = { ...(cfg.forca || {}) };
  const t0 = Date.now();
  let saida;
  try {
    if (p.tipo === 'dev') saida = await olharDev(p.mint, P, rpcRobo);
    else if (p.tipo === 'rede') { const d = await raioXDados(p.mint, { n: 20, cache: {} }); saida = riscoRede(d, P); }
    else saida = { erro: `tipo desconhecido ${p.tipo}` };
  } catch (e) { saida = { erro: e.message, motivos: [] }; }
  // relê antes de gravar (outra volta pode ter gravado no meio)
  const res2 = await lerJson(ARQ_RES, {});
  res2[`${p.tipo}:${p.mint}`] = { at: Date.now(), ms: Date.now() - t0, r: saida };
  for (const [k, v] of Object.entries(res2)) if (Date.now() - v.at > 24 * 3600000) delete res2[k];
  await gravarJson(ARQ_RES, res2);
  log(`${p.tipo} ${p.sym || p.mint.slice(0, 6)}: ${saida?.erro ? `erro (${saida.erro})` : 'ok'} em ${Math.round((Date.now() - t0) / 1000)} s (fila: ${pend.length - 1})`);
  return true;
}

const ATE = Date.now() + Number(process.argv[2] || 0) * 1000; // a rodada reinicia de tempos em tempos (pega código novo)
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  log('trabalhador de análise ligado');
  while (!process.argv[2] || Date.now() < ATE) {
    let fez = false;
    try { fez = await umaVolta(); } catch (e) { log(`erro: ${e.message}`); }
    await sleep(fez ? 300 : 2000);
  }
}
