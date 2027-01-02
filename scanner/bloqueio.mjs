// 19/12 (pedido da Kerah): LISTA NEGRA DE DEVS. Moeda cujo creator está na lista, ou que tem uma carteira bloqueada entre
// os donos, NÃO entra em nenhum lugar do Faro (Recém-lançadas, Radar em qualquer etapa, Radar de carteiras, compras ao
// vivo, avisos de qualquer tipo) e nenhum robô compra. O filtro é na entrada: a moeda fica de fora até o creator ser
// conhecido (decisão dela: segurar, não mostrar com selo).
// - listas/devs-bloqueados.json (no repositório, editável pelo GitHub): creators e donosBloqueados
// - devs-bloqueados-auto.json (no servidor): o robô inclui sozinho os devs e envolvidos de moedas que nasceram e morreram
//   (caíram 80%+ do topo antes de 1 h de vida e ficaram 15 min sem negócios)
// - devs-bloqueados-log.json (no servidor): cada moeda barrada, com mint, símbolo, creator, funil e motivo
import { readFile, writeFile, rename, mkdir, stat, appendFile, open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { semFontes } from './fontes.mjs'; // 31/12: a nnnL entre os donos não recusa a moeda
import { getJson, getTrades, getTokenAccounts, criadorNaBlockchain, getRugReport, origemDaMoeda } from './api.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = () => process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ARQ_LISTA = () => process.env.FARO_BLOQUEIO_ARQ || path.join(RAIZ, 'listas', 'devs-bloqueados.json');
const ARQ_AUTO = () => path.join(DIR(), 'devs-bloqueados-auto.json');
const ARQ_LOG = () => path.join(DIR(), 'devs-bloqueados-log.json');
const ENDERECO = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// Regras da moeda morta (decisão da Kerah, 19/12)
// 19/12 03:09 (Kerah, moedas wNNVy e AKYiS das Recém-lançadas: caíram 90%+ mas os snipers continuaram negociando, então
// os 15 min sem negócio nunca chegavam): queda de quedaRapidaPct% do topo tira na hora, sem esperar o silêncio
// 19/12 03:09 (Kerah: "vou mandando as que acho"): moedas listadas em moedasParaBanir (listas/devs-bloqueados.json)
// têm o dev e os envolvidos banidos pelo servidor, uma vez cada (a mesma busca da moeda que nasceu e morreu)
export async function moedasParaBanir() {
  const base = await lerJson(ARQ_LISTA(), {}), auto = await lerJson(ARQ_AUTO(), {});
  // 19/12 06:20 (Kerah mandou a DECK de novo: "golpe"): só o dev banido, sem os envolvidos (as negociações não vieram, ex.: 429 da
  // GeckoTerminal), não conta como feita. Tenta de novo os vendedores até 5 vezes (auto.mints[m].tentEnv)
  const comEnv = new Set(Object.values(auto.envolvidos || {}).map((x) => x?.mint));
  const feitas = new Set([...Object.values(auto.creators || {})].map((x) => x?.mint).filter((m) => comEnv.has(m) || (auto.mints?.[m]?.tentEnv || 0) >= 5).concat([...comEnv]).concat(Object.keys(auto.tentadas || {}).filter((m) => (auto.tentadas[m] || 0) >= 5)));
  return (base.moedasParaBanir || []).map((m) => String(m).trim()).filter((m) => ENDERECO.test(m) && !feitas.has(m));
}
export async function anotarTentativa(mint) {
  try { await mudarAuto((auto) => { auto.tentadas[mint] = (auto.tentadas[mint] || 0) + 1; }); } catch { /* tenta de novo */ }
}
// 22/12: a rodada, o laço ao vivo e as recém-lançadas gravam o mesmo arquivo. Cada mudança relê o arquivo na hora de gravar
// e só acrescenta o que é dela (antes um gravava por cima e apagava o ban que o outro tinha acabado de fazer). Arquivo que
// existe mas não deu para ler não é trocado por uma lista vazia: o erro sobe e o ban é tentado de novo depois
let filaAuto = Promise.resolve();
function mudarAuto(mudar) {
  const passo = filaAuto.then(async () => {
    let auto = {};
    try { auto = JSON.parse(await readFile(ARQ_AUTO(), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    auto.creators ||= {}; auto.envolvidos ||= {}; auto.mints ||= {}; auto.tentadas ||= {};
    mudar(auto);
    await mkdir(DIR(), { recursive: true });
    const tmp = `${ARQ_AUTO()}.${process.pid}.tmp`; await writeFile(tmp, JSON.stringify(auto, null, 1)); await rename(tmp, ARQ_AUTO());
  });
  filaAuto = passo.catch(() => {});
  return passo;
}

export const MORTA = { quedaPct: 80, semNegociosMin: 15, vidaMaxMinParaBan: 60, quedaRapidaPct: 90, despencouMin: 5, vigiaPct: 60, vigiaVoltaPct: 40, vigiaMin: 30, vigiaVidaMin: 60, quedaVelhaPct: 80 };
// 19/12 00:36 (Kerah): "caiu +80% de uma vez é ban" (despencou: ban em qualquer idade). "Se cair 60% e recuperar rápido, ok,
// mantém se não cair mais; mas se em menos de 30 min, última verificação 1 h, cair e morrer, é tchau": na primeira hora de
// vida, queda de vigiaPct% (60) do topo liga um relógio; voltou para menos de vigiaVoltaPct% (40) de queda = recuperou e
// desliga. Ainda 60% abaixo do topo depois de vigiaMin (30) min, ou ao completar vigiaVidaMin (60) min de vida = morta e ban
// despencouMin: caiu quedaPct% (80) em até 5 min desde o topo = morta na hora, mesmo com negócios seguindo (pedido da Kerah 19/12)

// 29/12 (Kerah, lista boa): devsLiberados em listas/devs-bloqueados.json, [{ dev, em, nota }]. Tira da lista negra o dev que o robô incluiu sozinho
// até "em" por causa do gráfico de uma moeda que depois seguiu viva. Não vale para creators (posto à mão) e, se ele der golpe depois, volta
export const liberadosDe = (base) => new Map((base?.devsLiberados || []).filter((x) => ENDERECO.test(String(x?.dev || '')) && Date.parse(x.em) > 0).map((x) => [x.dev, Date.parse(x.em)]));
export const livre = (lib, dev, x) => lib.has(dev) && (x?.at || 0) <= lib.get(dev);
const SUAVE = /fibo sem compras|perdeu a estrutura|queda sem movimenta|lançamento/i;
const vazio = () => ({ creators: new Set(), donos: new Set(), envolvidos: new Set(), mints: new Set(), info: {}, devGrandePct: 8 });
let lista = vazio(), lidaEm = 0, mtimes = '';

async function lerJson(arq, padrao) { try { return JSON.parse(await readFile(arq, 'utf8')); } catch { return padrao; } }
async function mtime(arq) { try { return (await stat(arq)).mtimeMs; } catch { return 0; } }

// Lista atual (arquivo do repositório + inclusões automáticas). Relê quando um dos arquivos muda (confere a cada 20 s)
export async function lerBloqueio({ forcar = false } = {}) {
  if (!forcar && Date.now() - lidaEm < 20000) return lista;
  lidaEm = Date.now();
  const ARQ_ANTIGA = path.join(DIR(), 'lista-negra.json');
  const m = `${await mtime(ARQ_LISTA())}|${await mtime(ARQ_AUTO())}|${await mtime(ARQ_ANTIGA)}`;
  if (!forcar && m === mtimes) return lista;
  const base = await lerJson(ARQ_LISTA(), {}), auto = await lerJson(ARQ_AUTO(), {});
  const L = vazio(), lib = liberadosDe(base), mintsLivres = new Set();
  // 31/12: moeda banida por engano (falha de leitura): tudo o que foi banido por causa dela até aquela hora deixa de valer
  const eng = new Map((base.banidasPorEngano || []).filter((x) => ENDERECO.test(String(x?.mint || '')) && Date.parse(x.em) > 0).map((x) => [x.mint, Date.parse(x.em)])), engano = (x) => eng.has(x?.mint) && (x.at || 0) <= eng.get(x.mint);
  for (const c of base.creators || []) if (ENDERECO.test(String(c).trim())) { L.creators.add(String(c).trim()); L.info[String(c).trim()] = 'lista negra de devs'; }
  for (const c of base.donosBloqueados || []) if (ENDERECO.test(String(c).trim())) L.donos.add(String(c).trim());
  for (const c of base.moedasParaBanir || []) if (ENDERECO.test(String(c).trim())) L.mints.add(String(c).trim());
  // 19/12 01:30: moedasEsconder = some de tudo sem ban (ex.: primeira vela vermelha que o robô ainda não conferiu)
  for (const c of base.moedasEsconder || []) if (ENDERECO.test(String(c).trim())) L.mints.add(String(c).trim());
  if (base.devCompraGrandePct === null || base.devCompraGrandePct === false) L.devGrandePct = null; else if (Number(base.devCompraGrandePct) > 0) L.devGrandePct = Number(base.devCompraGrandePct);
  for (const [c, x] of Object.entries(auto.creators || {})) if (livre(lib, c, x) || engano(x)) mintsLivres.add(x.mint); else if (ENDERECO.test(c)) { L.creators.add(c); L.info[c] ||= `dev de moeda que nasceu e morreu (${x?.sym || x?.mint?.slice(0, 6) || '?'})`; }
  for (const [c, x] of Object.entries(semFontes(auto.envolvidos || {}))) if (ENDERECO.test(c) && !engano(x)) { L.envolvidos.add(c); L.creators.add(c); L.info[c] ||= `envolvido em moeda que nasceu e morreu (${x?.sym || x?.mint?.slice(0, 6) || '?'})`; }
  for (const c of Object.keys(auto.mints || {})) if (ENDERECO.test(c) && !mintsLivres.has(c)) L.mints.add(c); // 19/12: a própria moeda que morreu (mesmo sem o dev)
  // 19/12 01:58 (Kerah: "dev na lista negra NÃO APARECE moeda dele em lugar nenhum"): a lista negra antiga (30/11, golpes
  // das compras automáticas e do Radar, lista-negra.json no servidor) também bloqueia, igual à nova. Antes ela só virava
  // "ALTO RISCO" nos sinais. Dev e carteiras de despejo de lá entram como creators (moeda criada por eles some)
  { const antiga = await lerJson(ARQ_ANTIGA, {});
    for (const [c, x] of Object.entries(antiga?.carteiras || {})) if (ENDERECO.test(c) && !L.creators.has(c)) {
      L.creators.add(c);
      const g = (x?.moedas || []).map((mo) => mo?.sym || mo?.mint?.slice(0, 6)).filter(Boolean)[0] || x?.sym || '?';
      L.info[c] = `${x?.papel === 'despejo' ? 'carteira de despejo' : 'dev'} de golpe anterior (${g})`;
    } }
  lista = L; mtimes = m;
  return lista;
}
// Só para os testes
export function _definirLista(L) { lista = { ...vazio(), ...L }; lidaEm = Date.now(); mtimes = 'teste'; }

// Moedas que cada carteira de donosBloqueados segura agora (uma consulta por carteira a cada 60 s).
// 22/12 (AU3Ltb barrou SYRUP +456% e Cheese +320%): só barra quando a carteira RECEBEU a moeda por transferência. Se ela
// comprou (mesmo com outra carteira pagando), não barra. A origem fica em donos-origem.json, dividida entre os processos.
// Enquanto não dá para ler a origem, a compra dela espera (donoPendente: ao vivo, rodada e compra automática); depois de 3 falhas, barra
let _donosMints = { at: 0, mints: new Map() }, _donosVoando = null, _donosPend = new Set();
const _origem = new Map(); // `${dono}|${mint}` -> { v, raw, n, at }
const ARQ_ORIGEM = () => path.join(DIR(), 'donos-origem.json');
export function donoPendente(mint) { return _donosPend.has(mint); }
export function _zerarDonos() { _donosMints = { at: 0, mints: new Map() }; _donosPend = new Set(); _origem.clear(); }
export async function mintsDosDonos(op = {}) {
  const L = await lerBloqueio();
  if (!L.donos.size) return new Map();
  if (Date.now() - _donosMints.at < 60000) return _donosMints.mints;
  return (_donosVoando ||= lerDonos(L, op).finally(() => { _donosVoando = null; }));
}
async function lerDonos(L, { ler = getTokenAccounts, origem = origemDaMoeda, prazoMs = 15000 } = {}) {
  const mints = new Map(_donosMints.mints), pend = new Set(), novas = [];
  for (const [k, x] of Object.entries(await lerJson(ARQ_ORIGEM(), {}))) if (!_origem.has(k) || (x.at || 0) > _origem.get(k).at) _origem.set(k, x);
  for (const d of L.donos) {
    try {
      for (const a of await ler(d)) {
        if (!a.mint || a.raw === '0' || !(Number(a.ui || a.raw || 0) > 0)) continue;
        const k = `${d}|${a.mint}`, o = _origem.get(k), raw = Number(a.raw || a.ui || 0);
        if (!a.conta || o?.v === 'transferencia' || (o && !o.v && o.n >= 3 && Date.now() - o.at < 10 * 60000)) { mints.set(a.mint, d); continue; }
        if (o?.v === 'compra' && raw <= o.raw) { if (mints.get(a.mint) === d) mints.delete(a.mint); continue; }
        novas.push({ k, d, mint: a.mint, conta: a.conta, raw }); // nova, ou o saldo subiu desde a última leitura
      }
    } catch { /* RPC fora: fica com a leitura anterior */ }
  }
  if (novas.length) {
    const fim = Date.now() + prazoMs, mudou = {}; let i = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < novas.length && Date.now() < fim) {
        const x = novas[i++], ant = _origem.get(x.k); let v = null;
        try { v = await origem(x.conta, x.d, x.mint); } catch { /* tenta de novo na próxima leitura */ }
        const r = { v, raw: x.raw, n: v ? 0 : (ant?.v ? 0 : ant?.n || 0) + 1, at: Date.now() }; _origem.set(x.k, r); mudou[x.k] = r; x.lida = r;
      }
    }));
    for (const x of novas) {
      if (x.lida?.v === 'compra') { if (mints.get(x.mint) === x.d) mints.delete(x.mint); } else if (x.lida?.v || x.lida?.n >= 3) mints.set(x.mint, x.d); else pend.add(x.mint);
    }
    try { const j = { ...(await lerJson(ARQ_ORIGEM(), {})), ...mudou }; for (const [k, x] of Object.entries(j)) if (Date.now() - (x.at || 0) > 7 * 86400000) delete j[k];
      await mkdir(DIR(), { recursive: true }); const tmp = `${ARQ_ORIGEM()}.${process.pid}.tmp`; await writeFile(tmp, JSON.stringify(j)); await rename(tmp, ARQ_ORIGEM()); } catch { /* só memória */ }
  }
  _donosMints = { at: Date.now(), mints }; _donosPend = pend;
  return mints;
}

// Motivo do bloqueio, ou null. creator: endereço ou null. holders: [{ owner, pct }] (RugCheck ou checagem própria).
// donosMints: Map(mint -> carteira) de mintsDosDonos
// 19/12 03:12 (Kerah: "não quero mais ver devs que compraram grande, podem dar golpe a qualquer momento"): a mesma regra
// do selo "dev comprou grande" das Recém-lançadas: compra do dev no lançamento acima de devGrandePct% do market cap (ou
// mais de 8 SOL sem o market cap). Esconde e não compra, mas não bane o dev. devLanc: { sol, pct }
export function motivoDevGrande(devLanc, L = lista) {
  if (!devLanc || L.devGrandePct == null) return null;
  const sol = Number(devLanc.sol) || 0, pct = devLanc.pct == null ? null : Number(devLanc.pct);
  if (!sol) return null;
  if ((pct != null && pct > L.devGrandePct) || (pct == null && sol > 8)) return `Dev comprou grande no lançamento (${sol.toFixed(2)} SOL${pct != null ? `, ${pct.toFixed(1)}% do supply` : ''})`;
  return null;
}
// Compra do dev no lançamento, pela aba Recém-lançadas (nascimentos.json do servidor, relido a cada 15 s)
let _nasc = { at: 0, mapa: new Map() };
export async function devLancDe(mint) {
  if (Date.now() - _nasc.at > 15000) {
    const j = await lerJson(path.join(DIR(), 'nascimentos.json'), null);
    if (j) { const mapa = new Map(); for (const m of j.moedas || []) if (m?.mint && m.compraSol > 0) mapa.set(m.mint, { sol: m.compraSol, pct: m.mcapSol > 0 ? (m.compraSol / m.mcapSol) * 100 : null }); _nasc = { at: Date.now(), mapa }; }
    else _nasc.at = Date.now();
  }
  return _nasc.mapa.get(mint) || null;
}

export function motivoBloqueio({ mint = null, creator = null, holders = null, donosMints = null, devLanc = null, compra = false }, L = lista) {
  if (mint && L.mints?.has(mint)) return 'Moeda marcada para banir (lista negra de devs)';
  { const g = motivoDevGrande(devLanc, L); if (g) return g; }
  if (creator && L.creators.has(creator)) return `Dev na lista negra (${L.info[creator] || 'lista negra de devs'})`;
  if (mint && donosMints?.has(mint)) return `Carteira bloqueada entre os donos (${donosMints.get(mint).slice(0, 6)}...)`;
  for (const h of holders || []) {
    const o = h?.owner || h?.address;
    if (!o) continue;
    if (L.donos.has(o) && _origem.get(`${o}|${mint}`)?.v !== 'compra') return `Carteira bloqueada entre os donos (${o.slice(0, 6)}...)`;
  }
  return compra || ESCONDE_ENV ? envolvidoEntre(holders, L) : null;
}
// 02/01/2027 06:50 (Kerah: "para de mostrar moedas cujo um dos donos participou de golpes, elas estão bem ruins"): desfaz o de 01/01 22:07 abaixo. Somem do painel e dos avisos, e o robô não compra nenhuma. As que ela tem na carteira seguem aparecendo
export const ESCONDE_ENV = true;
// 01/01/2027 22:07 (Kerah: "Pode sim"): dono que só participou de um golpe antigo (envolvido) NÃO esconde mais a moeda, vira alerta. Medido de 29/12 a 01/01: as escondidas dobravam em 19% dos casos
// (1.438 moedas), as livres em 8% (322); WAR, 5Chan, WARFIGHTER e FFD sumiram do Faro por isso. A compra automática segue sem entrar nelas (compra: true e alertaEnvolvido).
// Carteira de despejo (MiaoMiao e outras), dev na lista negra, moeda marcada e dev que comprou grande continuam iguais
export function envolvidoEntre(holders, L = lista) { const h = (holders || []).find((x) => L.envolvidos.has(x?.owner || x?.address) && Number(x.pct) >= 1); return h ? `Envolvido em moeda que nasceu e morreu entre os donos (${(h.owner || h.address).slice(0, 6)}..., ${Number(h.pct).toFixed(1)}%)` : null; }
const ARQ_ENV = () => path.join(DIR(), 'envolvidos-alerta.json'); let _env = { at: 0, m: {} };
async function lerEnv(forca = false) { if (forca || Date.now() - _env.at > 30000) _env = { at: Date.now(), m: (await lerJson(ARQ_ENV(), { moedas: {} })).moedas || {} }; return _env.m; }
export async function registrarEnvolvido({ mint, symbol = null, motivo }, log = console.log) {
  if (!mint || !motivo) return false; try { if ((await lerEnv())[mint]) return false; const m = await lerEnv(true); if (m[mint]) return false; const ag = Date.now(); m[mint] = { s: symbol, at: ag, motivo }; for (const k of Object.keys(m)) if (ag - m[k].at > 7 * 86400000) delete m[k];
    await mkdir(DIR(), { recursive: true }); const tmp = `${ARQ_ENV()}.${process.pid}.tmp`; await writeFile(tmp, JSON.stringify({ moedas: m })); await rename(tmp, ARQ_ENV()); log(`ALERTA (segue no Faro): ${symbol || mint.slice(0, 6)} - ${motivo}`); return true; } catch { return false; }
}
export async function alertaEnvolvido(mint) { return (await lerEnv().catch(() => ({})))[mint]?.motivo || null; }

// Criador da moeda. null = não deu agora (tenta de novo depois)
// 22/12 (sinais parados desde 19/12: ~300 compras presas esperando o dev, e saindo sem aviso depois de 30 min):
// 1. criadores.txt: as Recém-lançadas já recebem o dev de cada moeda da pump.fun junto com a criação. Agora guardam aqui, e
//    a rodada, o ao vivo e a força leem em vez de perguntar de novo (cada processo só tinha a própria memória)
// 2. pump.fun, depois a blockchain, depois o RugCheck; a pump.fun recusando várias vezes seguidas descansa 1 min
// 3. pedirCreators: fila separada, várias por vez, com espera crescente entre as tentativas da mesma moeda
// 4. resumoCreators: conta acertos e erros de cada fonte para o log
const _criador = new Map();
const ARQ_CRIADORES = (antes) => path.join(DIR(), antes ? 'criadores-antes.txt' : 'criadores.txt');
const CRIADORES_MAX = 6e6; // ~65 mil moedas por arquivo
let _cLido = null, _cVoando = null;
function guardarCriador(mint, c) { _criador.delete(mint); _criador.set(mint, c); if (_criador.size > 150000) _criador.delete(_criador.keys().next().value); }
function engolir(txt) { for (const l of txt.split('\n')) { const [m, c] = l.split(' '); if (ENDERECO.test(m || '') && ENDERECO.test(c || '') && !_criador.has(m)) guardarCriador(m, c); } }
export async function lerCriadores() { return (_cVoando ||= lerCriadoresAgora().catch(() => {}).finally(() => { _cVoando = null; })); }
async function lerCriadoresAgora() {
  const dir = DIR(), novo = !_cLido || _cLido.dir !== dir;
  if (novo) { try { engolir(await readFile(ARQ_CRIADORES(true), 'utf8')); } catch { /* ainda não existe */ } }
  let f; try { f = await open(ARQ_CRIADORES(), 'r'); } catch { return; }
  try {
    const st = await f.stat(); let pos = !novo && _cLido.ino === st.ino && st.size >= _cLido.pos ? _cLido.pos : 0;
    if (st.size > pos) { const b = Buffer.alloc(st.size - pos), { bytesRead } = await f.read(b, 0, b.length, pos), fim = b.subarray(0, bytesRead).lastIndexOf(10) + 1; engolir(b.subarray(0, fim).toString()); pos += fim; }
    _cLido = { dir, ino: st.ino, pos };
  } finally { await f.close(); }
}
// Só as Recém-lançadas trocam o arquivo (um processo só, para não perder linha)
export async function girarCriadores() { try { if ((await stat(ARQ_CRIADORES())).size > CRIADORES_MAX) await rename(ARQ_CRIADORES(), ARQ_CRIADORES(true)); } catch { /* ainda não existe */ } }

const _conta = {}, contar = (fonte, r) => { const f = (_conta[fonte] ||= { ok: 0, erros: {} }); if (r === true) f.ok++; else f.erros[r] = (f.erros[r] || 0) + 1; };
const motivoErro = (e) => { const m = String(e?.message || e); return /abort|timeout/i.test(m) || /Abort|Timeout/.test(e?.name || '') ? 'demorou' : (/\b([45]\d\d)\b/.exec(m) || [])[1] || 'sem conexão ou resposta com erro'; };
export function resumoCreators({ zerar = true } = {}) {
  const t = Object.entries(_conta).map(([f, x]) => `${f} ${x.ok} ok${Object.entries(x.erros).map(([e, n]) => `, ${n} ${e}`).join('')}`).join(' | ');
  if (zerar) for (const k of Object.keys(_conta)) delete _conta[k];
  return t;
}
let pumpFalhas = 0, pumpPausa = 0, rugVez = [], rugPausa = 0;
export async function resolverCreator(mint, { blockchain = true, pump = true, rug = blockchain, buscar = getJson, naBlockchain = criadorNaBlockchain, noRug = getRugReport } = {}) {
  if (_criador.has(mint)) return _criador.get(mint);
  let c = null;
  const bom = (x) => (x && ENDERECO.test(x) ? x : null);
  if (pump && (buscar !== getJson || Date.now() >= pumpPausa)) {
    try { const j = await buscar(`https://frontend-api-v3.pump.fun/coins/${mint}`, { timeoutMs: 3000, retries: 0 }); c = bom(j?.creator); contar('pump.fun', c ? true : 'sem dev'); pumpFalhas = 0; }
    catch (e) { const m = motivoErro(e); contar('pump.fun', m); if (m !== '404' && ++pumpFalhas >= 8) { pumpFalhas = 0; pumpPausa = Date.now() + 60000; } }
  }
  if (!c && blockchain) { try { c = bom(await naBlockchain(mint)); contar('blockchain', c ? true : 'sem dev'); } catch (e) { contar('blockchain', motivoErro(e)); } }
  if (!c && rug && Date.now() >= rugPausa) {
    rugVez = rugVez.filter((t) => Date.now() - t < 60000);
    if (rugVez.length < 10) { rugVez.push(Date.now()); try { c = bom((await noRug(mint))?.creator); contar('RugCheck', c ? true : 'sem dev'); } catch (e) { const m = motivoErro(e); contar('RugCheck', m); if (m === '429') rugPausa = Date.now() + 60000; } }
  }
  if (c) { lembrarCreator(mint, c); return c; }
  return null;
}
export function creatorLembrado(mint) { return _criador.get(mint) || null; }
export function lembrarCreator(mint, c) {
  if (!mint || !c || !ENDERECO.test(c)) return;
  const nova = !_criador.has(mint); guardarCriador(mint, c);
  if (nova && ENDERECO.test(mint)) appendFile(ARQ_CRIADORES(), `${mint} ${c}\n`).catch(() => { /* sem disco: fica na memória */ });
}

// Fila da leitura do dev. Espera até esperaMs pelas moedas pedidas; o que não chegou continua sendo lido por trás.
// A mesma moeda é tentada de novo depois de 15 s, 30 s, 1 min, 2 min e daí de 4 em 4 min
const _tent = new Map(), _fila = [], _naFila = new Map(); let _trab = 0;
export async function pedirCreators(mints, { paralelo = 6, esperaMs = 4000, resolver = resolverCreator } = {}) {
  await lerCriadores();
  const now = Date.now(), esperar = [];
  for (const m of new Set(mints)) {
    if (_criador.has(m)) { _tent.delete(m); continue; }
    if (_naFila.has(m)) { esperar.push(_naFila.get(m).p); continue; }
    if ((_tent.get(m)?.prox || 0) > now) continue;
    let ok; const p = new Promise((r) => { ok = r; }); _naFila.set(m, { p, ok }); _fila.push({ m, resolver }); esperar.push(p);
  }
  const trabalhar = async () => {
    for (let x; (x = _fila.shift());) {
      let c = null; try { c = _criador.get(x.m) || await x.resolver(x.m); } catch { /* conta como falha */ }
      if (c) _tent.delete(x.m); else { const n = (_tent.get(x.m)?.n || 0) + 1; _tent.set(x.m, { n, prox: Date.now() + Math.min(240, 15 * 2 ** (n - 1)) * 1000 }); if (_tent.size > 5000) _tent.delete(_tent.keys().next().value); }
      _naFila.get(x.m)?.ok(); _naFila.delete(x.m);
    }
  };
  while (_trab < paralelo && _fila.length) { _trab++; trabalhar().finally(() => { _trab--; }); }
  if (esperar.length) { let t; await Promise.race([Promise.all(esperar), new Promise((r) => { t = setTimeout(r, esperaMs); })]); clearTimeout(t); }
}

// Registro de cada moeda barrada (uma linha por moeda e funil)
let _regMem = null;
const _regVistos = new Set();
export async function registrarBloqueio({ mint, symbol = null, creator = null, funil, motivo }, log = console.log) {
  const k = `${mint}|${funil}`;
  if (_regVistos.has(k)) return false;
  try {
    // Relê do disco antes de gravar: o robô, o ao vivo, as Recém-lançadas e a força gravam no mesmo arquivo
    const disco = await lerJson(ARQ_LOG(), { moedas: [] }); _regMem = Array.isArray(disco.moedas) ? disco.moedas : (_regMem || []);
    if (_regMem.some((x) => x.mint === mint && x.funil === funil)) { _regVistos.add(k); return false; }
    _regVistos.add(k);
    log(`BLOQUEADA [${funil}]: ${symbol || mint.slice(0, 6)} (mint ${mint}, creator ${creator || 'desconhecido'}) - ${motivo}`);
    _regMem.push({ at: Date.now(), mint, symbol, creator, funil, motivo });
    if (_regMem.length > 5000) _regMem = _regMem.slice(-5000);
    await mkdir(DIR(), { recursive: true });
    const tmp = `${ARQ_LOG()}.${process.pid}.tmp`; await writeFile(tmp, JSON.stringify({ moedas: _regMem })); await rename(tmp, ARQ_LOG());
    return true;
  } catch { _regVistos.add(k); log(`BLOQUEADA [${funil}]: ${symbol || mint.slice(0, 6)} (mint ${mint}, creator ${creator || 'desconhecido'}) - ${motivo}`); return false; }
}

// As barradas por envolvido antes das 22:07 de 01/01 estão só no registro antigo
export async function jaBarradaPorEnvolvido(mint) { const L = (await lerJson(ARQ_LOG(), { moedas: [] })).moedas || []; return L.find((x) => x.mint === mint && /^Envolvido em moeda/.test(x.motivo || ''))?.motivo || null; }
// Checagem completa de uma moeda na entrada de um funil.
// Devolve { estado: 'ok' | 'bloqueada' | 'desconhecido', creator, motivo }
export async function checarMoeda({ mint, symbol = null, creator = null, holders = null, devLanc = undefined, funil, log = console.log, resolver = true, blockchain = true, compra = false }) {
  await lerBloqueio();
  const donosMints = await mintsDosDonos().catch(() => null);
  if (!creator && !_criador.has(mint)) await lerCriadores();
  let c = creator || _criador.get(mint) || null;
  if (!c && resolver) c = await resolverCreator(mint, { blockchain });
  if (c) lembrarCreator(mint, c);
  if (devLanc === undefined) devLanc = await devLancDe(mint).catch(() => null);
  const motivo = motivoBloqueio({ mint, creator: c, holders, donosMints, devLanc });
  if (!motivo) { const env = envolvidoEntre(holders); if (env) await registrarEnvolvido({ mint, symbol, motivo: env }, log); const al = compra || ESCONDE_ENV ? env || await alertaEnvolvido(mint) || (await jaBarradaPorEnvolvido(mint)) : null; if (al) return { estado: 'bloqueada', creator: c, motivo: al }; }
  if (motivo) { await registrarBloqueio({ mint, symbol, creator: c, funil, motivo }, log); return { estado: 'bloqueada', creator: c, motivo }; }
  if (!c || donoPendente(mint)) return { estado: 'desconhecido', creator: c, motivo: null };
  return { estado: 'ok', creator: c, motivo: null };
}

// MOEDA QUE NASCEU E MORREU. Acompanha topo e último negócio; devolve { morta, banir } quando a moeda caiu MORTA.quedaPct%
// do topo e ficou MORTA.semNegociosMin min sem negócios. banir = a queda veio antes de 1 h de vida.
// reg é o objeto da moeda (guarda topo, quando chegou na queda e desde quando está sem negócios).
// negocios5m: compras + vendas dos últimos 5 min (null = não sabe). nascida: hora da criação (ms)
export function vigiarMorte(reg, { preco, negocios5m, nascida, agora = Date.now() }, R = MORTA) {
  if (!(preco > 0)) return { morta: false, banir: false };
  if (!(reg.topo > 0) || preco > reg.topo) { reg.topo = preco; reg.topoEm = agora; reg.base = reg.minimo > 0 ? reg.minimo : preco; }
  if (!(reg.minimo > 0) || preco < reg.minimo) reg.minimo = preco; // 19/12: fundo antes do topo, para a fibo
  const queda = (1 - preco / reg.topo) * 100;
  if (queda >= R.quedaPct) { if (!reg.quedaEm) reg.quedaEm = agora; } else delete reg.quedaEm;
  if (negocios5m === 0) { if (!reg.semNegDesde) reg.semNegDesde = agora - 5 * 60000; } // 0 em 5 min: sem negócio desde 5 min atrás
  else if (negocios5m > 0) delete reg.semNegDesde;
  if (R.quedaRapidaPct && queda >= R.quedaRapidaPct) { if (!reg.quedaRapidaEm) reg.quedaRapidaEm = agora; } else delete reg.quedaRapidaEm;
  if (R.despencouMin && queda >= R.quedaPct && reg.topoEm > 0 && agora - reg.topoEm <= R.despencouMin * 60000) { if (!reg.despencouEm) reg.despencouEm = agora; }
  if (R.vigiaPct) {
    const vida = nascida > 0 ? agora - nascida : null;
    if (vida != null && vida <= (R.vigiaVidaMin + 10) * 60000) {
      if (queda >= R.vigiaPct) { if (!reg.q60Em && vida <= R.vigiaVidaMin * 60000) reg.q60Em = agora; } else if (queda < R.vigiaVoltaPct) delete reg.q60Em;
      if (reg.q60Em && queda >= R.vigiaPct && (agora - reg.q60Em >= R.vigiaMin * 60000 || vida >= R.vigiaVidaMin * 60000)) { if (!reg.vigiaEm) reg.vigiaEm = agora; }
    } else delete reg.q60Em;
  }
  const morta = !!reg.quedaRapidaEm || !!reg.despencouEm || !!reg.vigiaEm || (!!reg.quedaEm && !!reg.semNegDesde && agora - reg.semNegDesde >= R.semNegociosMin * 60000);
  const quedaEm = reg.quedaRapidaEm || reg.despencouEm || reg.q60Em || reg.quedaEm;
  const banir = morta && (!!reg.despencouEm || !!reg.vigiaEm || (nascida > 0 && quedaEm - nascida < R.vidaMaxMinParaBan * 60000));
  return { morta, banir, quedaPct: +queda.toFixed(1) };
}

// Dev e envolvidos (maiores vendedores do despejo) de uma moeda que nasceu e morreu entram em devs-bloqueados-auto.json.
// fora: carteiras que nunca entram (as seguidas e a dela)
// 19/12 01:39 (Kerah: "nas Recém-lançadas e Carteiras não quero nem sentir o cheiro de moeda de dev golpista, com histórico
// dessas moedas mortas"): dev com histórico = RugCheck marcou rugada ou "Creator history of rugged tokens", dev em série
// (mais que devMaxTokensAnteriores moedas) ou moedas anteriores que morreram (nenhuma passou de devAnterioresMcMinUsd).
// sum = summarizeRug (analyze.mjs). Devolve o motivo ou null
export function devHistoricoRuim(sum, f = {}) {
  if (!sum || sum.vazio) return null;
  if (sum.rugged) return 'RugCheck marcou como rugada';
  const r = (sum.dangerRisks || []).map((x) => x?.name || '').find((n) => /rug/i.test(n)); if (r) return `RugCheck: ${r}`;
  const n = sum.devPreviousTokens;
  if (n != null && n > (f.devMaxTokensAnteriores ?? 5)) return `dev em série: já criou ${n} moedas`;
  if (n > 0 && sum.devPrevMaxMc != null && sum.devPrevMaxMc < (f.devAnterioresMcMinUsd ?? 30000)) return `dev já lançou ${n} ${n === 1 ? 'moeda que morreu' : 'moedas que morreram'} (a maior chegou a US$ ${Math.round(sum.devPrevMaxMc / 1000)}k)`;
  return null;
}
// soDev: só o dev vai para o ban (moeda que ainda não despejou: os vendedores dela não são envolvidos de golpe)
export async function banirMorta({ mint, symbol = null, creator = null, nascida = null, fora = new Set(), funil, log = console.log, extras = [], soDev = false }) {
  const auto = await lerJson(ARQ_AUTO(), { creators: {}, envolvidos: {} });
  auto.creators ||= {}; auto.envolvidos ||= {}; auto.mints ||= {};
  const lib = liberadosDe(await lerJson(ARQ_LISTA(), {})); if (creator && lib.has(creator) && SUAVE.test(funil || '')) return 0; // liberado: só golpe bane de novo
  const jaDev = Object.entries(auto.creators).some(([d, x]) => x.mint === mint && !livre(lib, d, x));
  const temEnv = Object.values(auto.envolvidos).some((x) => x.mint === mint);
  // dev já banido: só volta para buscar os envolvidos que faltaram (até 5 tentativas)
  if (jaDev && (soDev || temEnv || (auto.mints[mint]?.tentEnv || 0) >= 5)) return 0;
  const mintNovo = !auto.mints[mint]; auto.mints[mint] = { ...(auto.mints[mint] || {}), sym: symbol || auto.mints[mint]?.sym || null, at: auto.mints[mint]?.at || Date.now(), funil: auto.mints[mint]?.funil || funil };
  if (jaDev) auto.mints[mint].tentEnv = (auto.mints[mint].tentEnv || 0) + 1;
  const dev = creator || (await resolverCreator(mint).catch(() => null));
  const agora = Date.now(), reg = { mint, sym: symbol, at: agora, funil };
  let n = 0;
  if (dev && !fora.has(dev) && (!auto.creators[dev] || livre(lib, dev, auto.creators[dev]))) { auto.creators[dev] = { ...reg, papel: 'dev' }; n++; }
  let vend = [];
  if (!soDev) try {
    const d = await getJson(`https://api.dexscreener.com/tokens/v1/solana/${mint}`, { timeoutMs: 8000, retries: 0 });
    const pair = (d || []).sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0))[0]?.pairAddress;
    if (pair) {
      const trades = await getTrades(pair), por = new Map();
      for (const t of trades || []) { if (t.kind !== 'sell' || !t.from || fora.has(t.from) || t.from === dev || (nascida && t.at < nascida)) continue; por.set(t.from, (por.get(t.from) || 0) + (t.usd || 0)); }
      const tot = [...por.values()].reduce((a, b) => a + b, 0);
      vend = [...por.entries()].filter(([, usd]) => usd >= 30 && usd >= tot * 0.1).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([e]) => e);
    }
  } catch { /* sem as negociações: entra só o dev */ }
  for (const e of vend) if (!auto.creators[e]) { auto.envolvidos[e] = { ...reg, papel: 'despejo' }; n++; }
  // 19/12 01:01 (Kerah, AGI: "pega a carteira desse dono e essas 7 ligadas"): carteiras da rede de insiders também
  let nRede = 0; for (const e of extras) if (ENDERECO.test(String(e || '')) && !fora.has(e) && e !== dev && !auto.creators[e] && !auto.envolvidos[e]) { auto.envolvidos[e] = { ...reg, papel: 'rede' }; n++; nRede++; }
  if (!n && !mintNovo && !jaDev) return 0;
  try {
    await mudarAuto((disco) => {
      disco.mints[mint] = { ...(disco.mints[mint] || {}), ...auto.mints[mint] };
      for (const [e, x] of Object.entries(auto.creators)) if (x.at === agora && x.mint === mint && (!disco.creators[e] || livre(lib, e, disco.creators[e]))) disco.creators[e] = x;
      for (const [e, x] of Object.entries(auto.envolvidos)) if (x.at === agora && x.mint === mint && !disco.creators[e]) disco.envolvidos[e] = x;
    });
    lidaEm = 0; await lerBloqueio({ forcar: true });
  } catch (e) { log(`ban automático: não gravei ${symbol || mint.slice(0, 6)} (${e.message})`); return 0; }
  if (jaDev && !n) { log(`BAN [${funil}]: ${symbol || mint.slice(0, 6)} - envolvidos ainda não encontrados (tentativa ${auto.mints[mint].tentEnv} de 5)`); return 0; }
  log(`BAN (nasceu e morreu) [${funil}]: ${symbol || mint.slice(0, 6)} - ${dev ? `dev ${dev}` : 'dev não encontrado'}${vend.length ? ` + ${vend.length} envolvidos` : ''}${nRede ? ` + ${nRede} da rede de insiders` : ''} na lista negra`);
  return n;
}

// 19/12 03:27 (Kerah: "não esqueça de vender meus restinhos de moeda pra liberar meu dindin"): pedidos de venda dela.
// listas/vender-agora.json, pedidos: [{ mint, pedidoEm }]. O robô vende 100% do saldo da carteira uma vez por pedido
// (pedidoEm novo = vende de novo), mesmo resto pequeno e mesmo com a venda automática desligada (é pedido dela)
const ARQ_VENDER = () => process.env.FARO_VENDER_ARQ || path.join(RAIZ, 'listas', 'vender-agora.json');
export async function vendasPedidas() {
  const j = await lerJson(ARQ_VENDER(), {});
  return (Array.isArray(j.pedidos) ? j.pedidos : []).filter((x) => x && MINT_OK.test(String(x.mint || ''))).map((x) => ({ mint: x.mint, pedidoEm: String(x.pedidoEm || '') }));
}
const MINT_OK = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// 19/12 03:29 (Kerah, SEYONG de 367 h nas Compraram agora: caiu 89% em 5 min no lançamento, em 03/12): moeda que o Faro
// não viu nascer (apareceu já velha, por carteira seguida ou no Radar) tem a primeira hora conferida nas velas de 1 min da
// GeckoTerminal. Despencou quedaPct% (80) do topo em até despencouMin (5) min, ou caiu quedaRapidaPct% (90), na primeira
// hora = nasceu e morreu: sai e o dev e os envolvidos vão para a lista negra. Resultado guardado por moeda (uma consulta só)
export function avaliarLancamento(velas, R = MORTA, criada = null) { // velas: [t(ms), abertura, máxima, mínima, fechamento], em ordem
  // repete a vigia ao vivo vela a vela (sem saber negócios: só as regras de queda)
  const reg = {}; let ult = null;
  const motivo = () => (reg.despencouEm ? 'despencou' : reg.quedaRapidaEm ? 'queda de 90%+' : reg.vigiaEm ? '60% sem recuperar' : 'morreu');
  // 19/12 01:07 (Kerah, 69YrJG: "já nasceu com candle vermelho de queda de 90%"): a abertura de cada vela também conta
  // (antes só o fechamento: a primeira vela que abria no topo e fechava -90% não tinha topo para comparar)
  for (const v of velas) {
    if (!(Number(v[4]) > 0)) continue; ult = v;
    let r = { morta: false };
    for (const [px, at] of [[Number(v[1]), v[0]], [Number(v[4]), v[0] + 59000]]) { if (!(px > 0)) continue; r = vigiarMorte(reg, { preco: px, negocios5m: null, nascida: criada || velas[0][0], agora: at }, R); if (r.morta) break; }
    if (r.morta) return { morta: true, banir: r.banir, quedaPct: r.quedaPct, em: v[0], minDoTopo: Math.round((v[0] - (reg.topoEm || v[0])) / 60000), regra: motivo() };
  }
  // sem negócio depois: confere a hora de vida com o último preço
  if (ult && criada && ult[0] < criada + R.vigiaVidaMin * 60000) {
    const r = vigiarMorte(reg, { preco: Number(ult[4]), negocios5m: null, nascida: criada, agora: criada + R.vigiaVidaMin * 60000 + 1000 }, R);
    if (r.morta) return { morta: true, banir: r.banir, quedaPct: r.quedaPct, em: criada + R.vigiaVidaMin * 60000, minDoTopo: Math.round((criada + R.vigiaVidaMin * 60000 - (reg.topoEm || criada)) / 60000), regra: motivo() };
  }
  return { morta: false };
}
const ARQ_LANC = () => path.join(DIR(), 'lancamentos-conferidos.json');
let _lanc = null;
export async function nasceuMortaHist(mint, { pair = null, criada = null, buscar = getJson, agora = Date.now() } = {}) {
  if (!_lanc) _lanc = await lerJson(ARQ_LANC(), {});
  const v0 = _lanc[mint];
  // 19/12 01:49: resultado "ok" vale 30 min (a queda do topo muda: Mario 64 SNES estava ok e caiu 80% depois); morta e sem velas ficam
  if (v0 && (v0.morta ? true : v0.semDados ? agora - v0.at < 6 * 3600000 : agora - v0.at < 30 * 60000)) return { ...v0, cache: true };
  if (!pair || !criada) {
    const d = await buscar(`https://api.dexscreener.com/tokens/v1/solana/${mint}`, { timeoutMs: 8000, retries: 0 }).catch(() => null);
    const p = (d || []).sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0))[0];
    pair = pair || p?.pairAddress || null; criada = criada || p?.pairCreatedAt || null;
  }
  if (!pair || !criada) return null;
  if (agora - criada < 65 * 60000) return null; // ainda na primeira hora: a vigia ao vivo cuida
  // primeira hora (vigia completa) e, se a moeda é mais velha que as 1.000 velas recentes, também as recentes (só a queda de
  // 80% de uma vez: 19/12 00:36, "Análise e Reprovadas: caiu +80% de uma vez é ban")
  const HDR = { headers: { accept: 'application/json;version=20230302' }, timeoutMs: 10000, retries: 0 };
  const velasDe = (j) => (j?.data?.attributes?.ohlcv_list || []).map((x) => [Number(x[0]) * 1000, +x[1], +x[2], +x[3], +x[4]]).filter((x) => x[0] >= criada - 60000 && x[4] > 0).sort((a, b) => a[0] - b[0]);
  const GTP = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pair}/ohlcv/minute?aggregate=1&currency=usd&token=base`;
  // 19/12 01:30: GeckoTerminal em pausa ou 429 = sem resposta (null, nada guardado). Antes virava "sem velas" e ficava
  // guardado 6 h: o log mostrava "15 sem velas" toda rodada e nenhuma moeda era conferida de verdade
  const jRec = await buscar(`${GTP}&limit=1000`, HDR).catch(() => null);
  if (!jRec) return null;
  const recentes = velasDe(jRec);
  let velas = recentes.filter((x) => x[0] <= criada + 65 * 60000);
  if (!(recentes.length && recentes[0][0] <= criada + 5 * 60000)) {
    const jIni = await buscar(`${GTP}&before_timestamp=${Math.floor(criada / 1000) + 65 * 60}&limit=70`, HDR).catch(() => null);
    if (!jIni) return null;
    velas = velasDe(jIni);
  }
  let r = velas.length >= 3 ? { at: agora, ...avaliarLancamento(velas, MORTA, criada) } : { at: agora, morta: false, semDados: !recentes.length };
  const px0 = velas[0] && velas[0][0] <= criada + 5 * 60000 ? { px0: velas[0][1], px0At: velas[0][0] } : null; // 23/12: preço de nascimento
  if (!r.morta && recentes.length >= 3) { // depois da primeira hora: só a queda de 80% de uma vez
    const R2 = { ...MORTA, quedaRapidaPct: null, vigiaPct: null, semNegociosMin: 1e9 };
    const d = avaliarLancamento(recentes.filter((x) => x[0] > criada + 60 * 60000), R2, criada);
    if (d.morta) r = { at: agora, ...d, banir: true }; else if (r.semDados) r = { at: agora, morta: false };
  }
  // 19/12 01:46 (Kerah, Goofy de 1.734 h nas Compraram agora, -95% do topo devagar; 01:49 Mario 64 SNES, 8 h, -80% em 2,3 h:
  // "não vou entrar em moeda em queda... não precisa banir que a queda demorou mais de 1 h"): moeda com mais de 1 h que está
  // quedaVelhaPct% (80) ou mais abaixo do topo da vida inteira = morta, sai SEM ban. Topo pelas velas de 1 min e, se elas não
  // alcançam o nascimento, pelas diárias
  if (!r.morta && !r.semDados && recentes.length) {
    let dv = [];
    if (!(recentes[0][0] <= criada + 5 * 60000)) {
      const jd = await buscar(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${pair}/ohlcv/day?aggregate=1&limit=1000&currency=usd&token=base`, HDR).catch(() => null);
      if (!jd) return null;
      dv = (jd?.data?.attributes?.ohlcv_list || []).map((x) => [Number(x[0]) * 1000, +x[2], +x[4]]).filter((x) => x[1] > 0 && x[2] > 0).sort((a, b) => a[0] - b[0]);
    }
    const topo = Math.max(0, ...dv.map((x) => x[1]), ...recentes.map((x) => x[2]));
    const ult = recentes.length ? recentes[recentes.length - 1][4] : dv.length ? dv[dv.length - 1][2] : 0;
    const q = topo > 0 && ult > 0 ? (1 - ult / topo) * 100 : 0;
    if (q >= (MORTA.quedaVelhaPct ?? 80)) r = { at: agora, morta: true, banir: false, quedaPct: Math.round(q), regra: 'em queda: 80%+ abaixo do topo da vida inteira', minDoTopo: null };
  }
  if (px0) r = { ...r, ...px0 };
  try {
    const atual = await lerJson(ARQ_LANC(), {}); _lanc = { ...atual, ..._lanc, [mint]: r };
    const ks = Object.keys(_lanc); if (ks.length > 20000) for (const k of ks.sort((a, b) => _lanc[a].at - _lanc[b].at).slice(0, ks.length - 20000)) delete _lanc[k];
    await mkdir(DIR(), { recursive: true }); const tmp = `${ARQ_LANC()}.${process.pid}.tmp`; await writeFile(tmp, JSON.stringify(_lanc)); await rename(tmp, ARQ_LANC());
  } catch { /* guarda só na memória */ }
  return r;
}
export function _zerarLancamentos() { _lanc = {}; }

// 19/12 01:09 (Kerah: "nasceu e fechou com candle vermelho... nem me mostra mais, tira de imediato de qualquer lugar"):
// a primeira vela de 1 min (GeckoTerminal) fechou abaixo da abertura = some de todas as listas, sem ban (o ban continua
// só pelas regras de queda). Uma consulta por moeda, guardada na memória
const _pv = new Map();
export function velaVermelha(v) { return !!v && Number(v[4]) > 0 && Number(v[1]) > 0 && Number(v[4]) < Number(v[1]); }
export async function primeiraVermelha(mint, { pair = null, criada = null, buscar = getJson, agora = Date.now() } = {}) {
  if (_pv.has(mint)) return _pv.get(mint);
  if (!pair || !criada) {
    const d = await buscar(`https://api.dexscreener.com/tokens/v1/solana/${mint}`, { timeoutMs: 8000, retries: 0 }).catch(() => null);
    const p = (d || []).sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0))[0];
    pair = pair || p?.pairAddress || null; criada = criada || p?.pairCreatedAt || null;
  }
  if (!pair || !criada || agora - criada < 90000) return null; // a primeira vela ainda não fechou
  const j = await buscar(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${pair}/ohlcv/minute?aggregate=1&currency=usd&token=base&before_timestamp=${Math.floor(criada / 1000) + 180}&limit=5`, { headers: { accept: 'application/json;version=20230302' }, timeoutMs: 10000, retries: 0 }).catch(() => null);
  const velas = (j?.data?.attributes?.ohlcv_list || []).map((x) => x.map(Number)).filter((x) => x[0] * 1000 >= criada - 60000).sort((a, b) => a[0] - b[0]);
  if (!velas.length) { if (j) _pv.set(mint, false); return j ? false : null; }
  const r = velaVermelha(velas[0]); _pv.set(mint, r); if (_pv.size > 20000) _pv.delete(_pv.keys().next().value);
  return r;
}

// 19/12 02:14 (Kerah, The Pumpfun Deck: "alerta de queda, abaixo da fibo de 60, não recuperou e compra zerou? Ban"): preço
// abaixo da fibo 61,8% (do fundo antes do topo até o topo), sem nenhuma compra em 5 min, em duas leituras seguidas com
// pelo menos 4 min entre elas = morta e ban. Usa o topo e o fundo que vigiarMorte guarda em reg
export function fiboMorta(reg, { preco, compras5m, agora = Date.now() }) {
  if (!(preco > 0) || !(reg.topo > 0) || !(reg.base > 0) || reg.base >= reg.topo) return false;
  const fib = reg.topo - 0.618 * (reg.topo - reg.base);
  if (preco < fib && compras5m === 0) { if (!reg.fiboEm) reg.fiboEm = agora; return agora - reg.fiboEm >= 4 * 60000; }
  delete reg.fiboEm; return false;
}
