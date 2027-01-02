import { createHash } from 'node:crypto';
// Servidor do painel no servidor da Hostinger.
// Entrega a pasta docs/ (o painel) e o data.enc.json que o robô grava a cada rodada.
// Escuta só em 127.0.0.1: ninguém de fora chega aqui direto. Quem entrega para a internet é o
// túnel do Cloudflare (cloudflared), com o login do Cloudflare Access na frente.
// Só leitura nos arquivos: entrega só o que está em docs/. A única escrita é a lista de aparelhos que recebem
// avisos no celular (push), pelas rotas /push/..., e a lista de moedas que ela reprovou à mão (/radar/...),
// tudo atrás do mesmo login do Cloudflare.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Reserva from '../scanner/reserva.mjs';
import * as Fontes from '../scanner/fontes-teste.mjs'; import { salvarOnda } from '../scanner/onda.mjs'; import { pausar as pausarKerah, salvarValor as salvarValorKerah } from '../scanner/jeito.mjs'; import { salvar as salvarCopiaK, salvarValor as salvarValorCopiaK } from '../scanner/copia-kerah.mjs';
import { rotaApi } from '../scanner/api-muse.mjs';
import { chaves, guardarAparelho, tirarAparelho, avisar, historico } from '../scanner/push.mjs';
import { reprovar, desfazer, definirSegurar, lerSegurar, definirSegurarLote, lerSeguidas, salvarSeguida, removerSeguida, lerFavs, salvarFavs, pedirAnalise, lerBusca, salvarBusca, lerAcomp, salvarAcomp, lerNotas, salvarNota, lerGolpistas, removerGolpista } from '../scanner/manual.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const PORT = Number(process.env.FARO_PAINEL_PORTA || 8080);
const HOST = '127.0.0.1';

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// O robô regrava o data.enc.json a cada rodada (e o git troca o arquivo ao alinhar com o GitHub).
// Se pegarmos o arquivo no meio da troca, entregamos a última versão boa em vez de um JSON quebrado.
let ultimoDados = null, ultimaTag = '';
async function dados() {
  try {
    const buf = await readFile(path.join(ROOT, 'data.enc.json'));
    if (ultimoDados && buf.equals(ultimoDados)) return ultimoDados;
    JSON.parse(buf.toString('utf8'));
    ultimoDados = buf;
    ultimaTag = '"' + createHash('sha1').update(buf).digest('base64url').slice(0, 20) + '"';
  } catch { /* usa a última versão boa */ }
  return ultimoDados;
}

const seguranca = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
};

function responder(res, status, corpo, headers = {}) {
  res.writeHead(status, { ...seguranca, ...headers });
  res.end(corpo);
}

const json = (res, status, obj) => responder(res, status, JSON.stringify(obj), { 'Content-Type': TIPOS['.json'], 'Cache-Control': 'no-store' });
function lerCorpo(req, max = 8192) {
  return new Promise((ok, falha) => {
    let tam = 0; const partes = [];
    req.on('data', (c) => { tam += c.length; if (tam > max) { falha(new Error('grande demais')); req.destroy(); } else partes.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(partes).toString('utf8') || '{}')); } catch { falha(new Error('JSON inválido')); } });
    req.on('error', falha);
  });
}
// Avisos no celular. Só aceita pedidos vindos da própria página (mesma origem), contra outro site tentar usar a sessão.
// Lista inicial das carteiras seguidas: a do config.json (até a primeira mudança pelo painel)
async function seguirPadrao() {
  try { return JSON.parse(await readFile(new URL('../config.json', import.meta.url), 'utf8')).seguir?.carteiras || []; } catch { return []; }
}
// 30/11: contas de moeda da carteira (para fechar as mortas), sem importar o código do robô: o painel fica independente
const PROGS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
async function contasDaCarteira(dono) {
  const url = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', out = [];
  for (const programId of PROGS) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [dono, { programId }, { encoding: 'jsonParsed' }] }), signal: AbortSignal.timeout(20000) });
    const j = await r.json(); if (j.error) throw new Error(j.error.message || 'erro no RPC');
    for (const a of j.result?.value || []) { const i = a.account?.data?.parsed?.info; if (i?.mint) out.push({ conta: a.pubkey, prog: programId, mint: i.mint, raw: i.tokenAmount?.amount || '0', ui: Number(i.tokenAmount?.uiAmount || 0), congelada: i.state === 'frozen' }); }
  }
  return out;
}
async function rotaPush(req, res, rota) {
  if (rota === '/push/chave' && req.method === 'GET') {
    const k = await chaves({ criar: true });
    return json(res, 200, { publicKey: k.publicKey });
  }
  if (rota === '/radar/favs' && req.method === 'GET') return json(res, 200, await lerFavs());
  if (rota === '/radar/acomp' && req.method === 'GET') return json(res, 200, await lerAcomp());
  if (rota === '/radar/segurar' && req.method === 'GET') return json(res, 200, { mints: await lerSegurar() });
  // 03/12: compras das carteiras seguidas nos últimos 30 min, lidas a cada 15 s por scanner/ao-vivo.mjs
  if (rota === '/radar/ao-vivo' && req.method === 'GET') { try { const j = JSON.parse(await readFile(path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'ao-vivo.json'), 'utf8')); return json(res, 200, { at: j.at || 0, compras: j.compras || [] }); } catch { return json(res, 200, { at: 0, compras: [] }); } }
  // 10/12: moedas que acabaram de nascer na pump.fun, lidas pelo laço scanner/nascimentos.mjs.
  // Sem esta rota o painel pede radar/nascimentos, leva 405 e a aba Recém-lançadas fica vazia
  // (o laço grava o arquivo, mas ninguém o serve). Mesmo formato da rota ao-vivo acima.
  // Atenção: o painel é um serviço (faro-lab-painel) e só lê este arquivo ao reiniciar — depois
  // do push, é preciso `systemctl restart faro-lab-painel` no servidor para a rota valer.
  if (rota === '/radar/nascimentos' && req.method === 'GET') { try { const j = JSON.parse(await readFile(path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'nascimentos.json'), 'utf8')); return json(res, 200, { at: j.at || 0, moedas: j.moedas || [] }); } catch { return json(res, 200, { at: 0, moedas: [] }); } }
  if (rota === '/radar/notas' && req.method === 'GET') return json(res, 200, await lerNotas());
  if (rota === '/radar/lista-negra' && req.method === 'GET') return json(res, 200, { carteiras: await lerGolpistas() });
  if (rota === '/radar/contas' && req.method === 'GET') {
    const dono = new URL(req.url, 'http://x').searchParams.get('dono') || '';
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(dono)) return json(res, 400, { erro: 'Endereço inválido' });
    try { return json(res, 200, { contas: await contasDaCarteira(dono) }); } catch (e) { return json(res, 502, { erro: e.message }); }
  }
  if (rota === '/radar/busca' && req.method === 'GET') return json(res, 200, await lerBusca());
  if (rota === '/radar/seguidas' && req.method === 'GET') return json(res, 200, { carteiras: await lerSeguidas(await seguirPadrao()) });
  if (rota === '/push/historico' && req.method === 'GET') {
    const desde = Number(new URL(req.url, 'http://x').searchParams.get('desde')) || 0;
    return json(res, 200, { itens: (await historico(desde)).slice(-100) });
  }
  if (rota === '/radar/chave-compra' && req.method === 'GET') return json(res, 200, Reserva.estado());
  if (rota === '/radar/chave-dexploit' && req.method === 'GET') return json(res, 200, Reserva.estadoDex()); // só diz se tem, nunca mostra a chave
  if (req.method !== 'POST') return responder(res, 405, 'Método não permitido', { Allow: 'POST' });
  const origem = req.headers.origin || '';
  const permitidas = [process.env.FARO_PAINEL_ORIGEM || 'https://meufaro.tech', `https://${req.headers.host}`];
  if (!origem || !permitidas.includes(origem)) return responder(res, 403, 'Origem não permitida');
  if (!/^application\/json/.test(req.headers['content-type'] || '')) return responder(res, 415, 'Use JSON');
  let corpo;
  try { corpo = await lerCorpo(req, rota === '/radar/nota' ? 16384 : 8192); } catch (e) { return responder(res, 400, e.message); }
  try {
    if (rota === '/push/assinar') {
      const n = await guardarAparelho(corpo, req.headers['user-agent'] || '');
      return json(res, 200, { ok: true, aparelhos: n });
    }
    if (rota === '/push/sair') return json(res, 200, { ok: true, aparelhos: await tirarAparelho(String(corpo.endpoint || '')) });
    if (rota === '/radar/chave-compra') return json(res, 200, { ok: true, ...(corpo.remover === true ? await Reserva.remover() : await Reserva.salvar(corpo.chave)) });
    if (rota === '/radar/valor-copia') return json(res, 200, { ok: true, ...salvarValorCopiaK(corpo.usd) }); // 01/01 21:37: valor da cópia da 💎, separado. Não liga a cópia
    if (rota === '/radar/valor-kerah') return json(res, 200, { ok: true, ...salvarValorKerah(corpo.usd) }); // 01/01 20:12: valor por compra do perfil Kerah (1, 2, 3, 5 ou 10). Não liga a compra
    if (rota === '/radar/pausa-kerah') return json(res, 200, { ok: true, ...pausarKerah(corpo.on) }); // 01/01 18:50: pausa só das compras de US$ 5 do perfil Kerah
    if (rota === '/radar/copia-kerah') return json(res, 200, { ok: true, ...salvarCopiaK(corpo.on) }); // 01/01 17:07: copiar a 7eJ9 dentro do perfil Kerah (scanner/copia-kerah.mjs). Quem liga é a Kerah
    if (rota === '/radar/onda') return json(res, 200, { ok: true, ...salvarOnda(corpo.on) }); // 01/01: liga e desliga o teste da onda (scanner/onda.mjs). Quem liga é a Kerah
    if (rota === '/radar/kerah-fontes') return json(res, 200, { ok: true, ...Fontes.salvarModo(String(corpo.modo || '')) }); // 31/12: Todas ou Só as 4 do teste. Não liga a compra
    if (rota === '/radar/chave-dexploit') return json(res, 200, { ok: true, ...(corpo.remover === true ? await Reserva.removerDex() : await Reserva.salvarDex(corpo.chave)) });
    // 21/11: reprovar uma moeda do Radar à mão (o robô aplica na próxima rodada)
    if (rota === '/radar/reprovar') return json(res, 200, { ok: true, total: await reprovar(String(corpo.mint || ''), corpo.simbolo) });
    // 21/11: alvo do modo Segurar só para uma moeda (0 = regras normais)
    if (rota === '/radar/segurar-lote') return json(res, 200, { ok: true, n: await definirSegurarLote(corpo.mints, Number(corpo.alvo)) });
    if (rota === '/radar/segurar') { await definirSegurar(String(corpo.mint || ''), Number(corpo.alvo)); return json(res, 200, { ok: true }); }
    // 26/11: carteiras que ela segue (incluir ou renomear, e excluir). 29/11: ligado true/false = seguir ou pausar
    if (rota === '/radar/seguir') return json(res, 200, { ok: true, carteiras: await salvarSeguida(corpo.endereco, corpo.apelido, await seguirPadrao(), typeof corpo.ligado === 'boolean' ? corpo.ligado : undefined, typeof corpo.avisar === 'boolean' ? corpo.avisar : undefined) });
    // 29/11: botão Analisar (moeda de carteira seguida vai para a análise de segurança na próxima rodada)
    if (rota === '/radar/busca') return json(res, 200, { ok: true, ...(await salvarBusca(corpo.pausada === true)) });
    if (rota === '/radar/analisar') return json(res, 200, { ok: true, total: await pedirAnalise(String(corpo.mint || ''), corpo.simbolo) });
    if (rota === '/radar/seguir-remover') return json(res, 200, { ok: true, carteiras: await removerSeguida(corpo.endereco, await seguirPadrao()) });
    // 28/11: favoritas no servidor (mesma lista em todos os aparelhos; o robô lê na próxima rodada)
    if (rota === '/radar/favs') return json(res, 200, { ok: true, ...(await salvarFavs(corpo.mints)) });
    if (rota === '/radar/acomp') return json(res, 200, { ok: true, ...(await salvarAcomp(corpo.mints)) });
    // 03/12: bloco de notas da moeda
    if (rota === '/radar/nota') return json(res, 200, { ok: true, ...(await salvarNota(corpo.mint, corpo.texto)) });
    if (rota === '/radar/lista-negra-remover') return json(res, 200, { ok: true, ...(await removerGolpista(String(corpo.endereco || ''))) });
    if (rota === '/radar/desfazer') return json(res, 200, { ok: true, total: await desfazer(String(corpo.mint || '')) });
    if (rota === '/push/teste') {
      const n = await avisar({ titulo: 'Faro: avisos ligados', texto: 'Pronto! Agora o robô te avisa mesmo com o app fechado.', chave: `teste-${Date.now()}` });
      return json(res, 200, { ok: n > 0, enviados: n });
    }
  } catch (e) { return responder(res, 400, e.message); }
  return responder(res, 404, 'Não encontrado');
}

const server = createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://local'); } catch { return responder(res, 400, 'Endereço inválido'); }
  // 07/12: API só de leitura da Muse (chave própria; o Cloudflare Access libera só este caminho)
  if (url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/')) return rotaApi(req, res, url, json);
  if (url.pathname.startsWith('/push/') || url.pathname.startsWith('/radar/')) return rotaPush(req, res, url.pathname);
  if (req.method !== 'GET' && req.method !== 'HEAD') return responder(res, 405, 'Método não permitido', { Allow: 'GET, HEAD' });
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return responder(res, 400, 'Endereço inválido'); } // 22/12: "/%" derrubava o painel
  if (rel.endsWith('/')) rel += 'index.html';
  const arquivo = path.resolve(ROOT, '.' + rel);
  if (!arquivo.startsWith(ROOT + path.sep)) return responder(res, 403, 'Proibido');
  const nome = path.basename(arquivo);
  if (nome.startsWith('.')) return responder(res, 404, 'Não encontrado');

  try {
    if (nome === 'data.enc.json') {
      const buf = await dados();
      if (!buf) return responder(res, 503, 'Dados ainda não disponíveis', { 'Retry-After': '10' });
      // 30/11 (verificação geral): o painel pergunta a cada minuto, mas o robô só grava a cada ~2 min. Se não mudou,
      // responde 304 (sem corpo) em vez de mandar os 5 MB de novo. Vale ouro no celular
      const inm = String(req.headers['if-none-match'] || '').replace(/^W\//, '');
      if (ultimaTag && inm === ultimaTag) return responder(res, 304, undefined, { ETag: ultimaTag, 'Cache-Control': 'no-cache' });
      return responder(res, 200, req.method === 'HEAD' ? undefined : buf, { 'Content-Type': TIPOS['.json'], 'Cache-Control': 'no-cache', ETag: ultimaTag, 'X-Faro-Tag': ultimaTag });
    }
    const st = await stat(arquivo);
    if (!st.isFile()) return responder(res, 404, 'Não encontrado');
    const buf = await readFile(arquivo);
    const tipo = TIPOS[path.extname(arquivo)] || 'application/octet-stream';
    // Painel e service worker sem cache, para as atualizações aparecerem na hora; ícones podem ficar 1 dia
    const cache = /\.(png|svg|ico)$/.test(arquivo) ? 'public, max-age=86400' : 'no-cache';
    return responder(res, 200, req.method === 'HEAD' ? undefined : buf, { 'Content-Type': tipo, 'Cache-Control': cache });
  } catch {
    return responder(res, 404, 'Não encontrado');
  }
});

// 30/12: código novo só valia depois de um "systemctl restart" no terminal. Agora ele percebe que mudou e sai: o systemd liga de novo em 5 s
const MEUS = ['./painel.mjs', '../scanner/manual.mjs', '../scanner/reserva.mjs', '../scanner/push.mjs', '../scanner/api-muse.mjs'].map((f) => fileURLToPath(new URL(f, import.meta.url)));
const tempos = () => MEUS.map((f) => { try { return statSync(f).mtimeMs; } catch { return 0; } }).join(), subi = tempos();
setInterval(() => { if (tempos() !== subi) { console.log('Código do painel mudou: reiniciando'); process.exit(0); } }, 30000).unref();

server.listen(PORT, HOST, () => console.log(`Painel do Faro em http://${HOST}:${PORT} (pasta ${ROOT})`));
