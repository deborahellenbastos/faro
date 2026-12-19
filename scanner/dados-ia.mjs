// 07/12 22:35 (pedido da Kerah): retrato do Faro para a API de leitura da Muse (outra IA), em /api/v1 no painel.
// Vai TUDO o que o robô sabe (carteira do robô, saldo, compras e vendas, compra automática, vigia, Radar, carteiras
// seguidas, simulação), MENOS segredos: chaves de API (Jupiter etc.), senha, chave da carteira e inscrições de aviso
// no celular. Os segredos não ficam no estado do robô (vêm do ambiente do servidor) e, por garantia, qualquer campo com
// nome de segredo ou valor com cara de chave privada é apagado antes de publicar.
// Fica só no servidor (não vai para o GitHub). Para desligar: FARO_DADOS_IA=0
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { ARQ_AUTO } from './seguir-auto.mjs';

const SEGREDO = /^(jupKey|apiKey|api_key|key|keys|secret|secretKey|privateKey|private_key|senha|password|pass|auth|token|accessToken|refreshToken|p256dh|endpoint|subscription|subscriptions|vapid.*|cookie|cookies|seed|mnemonic)$/i;
// valor com cara de chave privada da Solana (base58 de 87-88 caracteres) ou de chave de API (sk-..., hex longo)
const VALOR_SEGREDO = (v) => typeof v === 'string' && (/^[1-9A-HJ-NP-Za-km-z]{85,90}$/.test(v) || /^sk-[A-Za-z0-9_-]{16,}$/.test(v) || /^[a-f0-9]{48,}$/i.test(v));
// campos pesados das moedas que não ajudam a análise (gráficos guardados, históricos ponto a ponto)
const PESADO = new Set(['candles', 'hist', 'pxWin', 'spark', 'sparkline', 'velas', 'trades', 'tr', 'rugRaw', 'report']);

export function limpar(v, prof = 0) {
  if (prof > 12) return null;
  if (Array.isArray(v)) return v.slice(-500).map((x) => limpar(x, prof + 1));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (SEGREDO.test(k) || VALOR_SEGREDO(x)) continue;
      o[k] = limpar(x, prof + 1);
    }
    return o;
  }
  return VALOR_SEGREDO(v) ? null : v;
}

export async function montarDadosIa(state, { root } = {}) {
  const ler = async (arq) => { try { return JSON.parse(await readFile(arq, 'utf8')); } catch { return null; } };
  const agora = Date.now();
  const tokens = {};
  for (const [mint, t] of Object.entries(state?.tokens || {})) {
    // moedas das últimas 48 h, as da carteira e as que já foram aprovadas: o resto é histórico antigo e pesado
    const recente = Math.max(t.firstSeen || 0, t.approvedAt || 0, t.rejectedAt || 0, t.lastSeen || 0, t.updatedAt || 0) > agora - 48 * 3600000;
    if (!recente && !t.held && !t.approvedAt) continue;
    const o = {};
    for (const [k, x] of Object.entries(t)) if (!PESADO.has(k)) o[k] = x;
    if (Array.isArray(t.seguidaEv)) o.seguidaEv = t.seguidaEv.slice(-60);
    // preço na hora da aprovação (do histórico a cada 5 min, que não vai inteiro): para a variação desde a aprovação
    if (t.approvedAt && Array.isArray(t.hist) && t.hist.length) { const h = t.hist.reduce((m, x) => (Math.abs(x[0] - t.approvedAt) < Math.abs(m[0] - t.approvedAt) ? x : m)); if (Math.abs(h[0] - t.approvedAt) < 15 * 60000) o.approvedPx = h[1]; }
    tokens[mint] = o;
  }
  const { tokens: _t, config: _c, jupKey: _j, esperaCreator: _e, ...resto } = state || {};
  // 19/12 (lista negra de devs): a Muse também não vê moeda esperando o creator nem moeda bloqueada
  { const esp = state?.esperaCreator || {}, bl = state?.bloqueadas || {}; resto.seguirLog = (resto.seguirLog || []).filter((x) => !esp[x.mint] && !bl[x.mint]); }
  let config = null; try { config = JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8')); } catch { /* sem config */ }
  const dados = {
    geradoEm: new Date().toISOString(),
    leiaMe: 'Dados do robô Faro (memecoins na Solana). Horários em ms (epoch, UTC). Valores em SOL salvo indicação. Sem segredos.',
    config,
    estado: resto, // carteira do robô (endereço, saldo, operações), compra/venda automática, perfis, simulações, listas negras, carteiras seguidas...
    tokens, // moedas: status no Radar, nota, checagens, motivos, mercado, posição
    compraAutomatica: await ler(ARQ_AUTO), // compras, tentativas, simulação de entrada, travas
    vigia: await ler('/tmp/faro-vigia.json'), // vendas do robô (motivo, valor recebido)
    listaNegra: (await ler(path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'lista-negra.json')))?.carteiras || null, // devs e donos de golpes
  };
  return limpar(dados);
}

// Grava o retrato (já sem segredos) no disco do servidor, a cada rodada. Quem entrega é a API de leitura
// (scanner/api-muse.mjs, pelo painel em /api/v1/...), com chave. Nada disso vai para o GitHub
export const ARQ_SNAPSHOT = path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'api-snapshot.json');
export async function salvarSnapshotApi(state, { root, log = console.log } = {}) {
  if (process.env.GITHUB_ACTIONS || process.env.FARO_DADOS_IA === '0') return;
  try {
    const dados = await montarDadosIa(state, { root });
    const tmp = ARQ_SNAPSHOT + '.tmp';
    await writeFile(tmp, JSON.stringify(dados)); await rename(tmp, ARQ_SNAPSHOT);
  } catch (e) { log(`API de leitura: não consegui gravar o retrato (${e.message})`); }
}
