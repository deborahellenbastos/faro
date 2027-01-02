// Reprovação manual (21/11, pedido da Kerah): ela tira uma moeda do Radar pelo painel (meufaro.tech).
// O servidor do painel grava a lista aqui e o robô lê a cada rodada. Fica no servidor (pasta de estado),
// fora do git, como a lista de aparelhos do push.
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { semFontes } from './fontes.mjs';

const DIR = process.env.FARO_PUSH_DIR || '/var/lib/faro';
const ARQ = () => path.join(DIR, 'reprovadas-manual.json');
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function lerReprovadas() {
  try { const j = JSON.parse(await readFile(ARQ(), 'utf8')); return j && typeof j.mints === 'object' ? j.mints : {}; } catch { return {}; }
}
async function gravar(mints) {
  await mkdir(DIR, { recursive: true });
  const tmp = ARQ() + '.tmp';
  await writeFile(tmp, JSON.stringify({ mints }, null, 2));
  await rename(tmp, ARQ());
}
export async function reprovar(mint, simbolo = '') {
  if (!MINT.test(String(mint))) throw new Error('Endereço de moeda inválido');
  const m = await lerReprovadas();
  m[mint] = { at: Date.now(), simbolo: String(simbolo || '').slice(0, 24) };
  const ord = Object.entries(m).sort((a, b) => b[1].at - a[1].at).slice(0, 500);
  await gravar(Object.fromEntries(ord));
  return ord.length;
}
export async function desfazer(mint) {
  const m = await lerReprovadas();
  delete m[String(mint)];
  await gravar(m);
  return Object.keys(m).length;
}

// 21/11: quando o código do servidor do painel muda (git), reinicia ele sozinho. Os dois rodam com o usuário faro;
// o systemd (Restart=always) sobe o painel de novo em 5 s, já com o código novo. Só no servidor, nunca no GitHub.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export async function atualizarPainel(log = () => {}) {
  if (process.env.GITHUB_ACTIONS) return false;
  const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const h = createHash('sha1');
  try { for (const f of ['infra/painel.mjs', 'scanner/push.mjs', 'scanner/manual.mjs', 'scanner/api-muse.mjs']) h.update(await readFile(path.join(raiz, f))); } catch { return false; }
  const versao = h.digest('hex'), arq = path.join(DIR, 'painel-versao');
  let antiga = ''; try { antiga = (await readFile(arq, 'utf8')).trim(); } catch { /* primeira vez */ }
  if (antiga === versao) return false;
  try { await mkdir(DIR, { recursive: true }); await writeFile(arq, versao); } catch { return false; }
  // 08/12: só o painel DESTA cópia (com o laboratório no mesmo servidor, 'infra/painel.mjs' pegaria os dois)
  await new Promise((ok) => execFile('pkill', ['-f', path.join(raiz, 'infra/painel.mjs')], () => ok()));
  log('Painel do servidor reiniciado com o código novo');
  return true;
}

// 21/11 (pedido da Kerah): alvo do modo Segurar escolhido moeda por moeda no painel (qualquer moeda na carteira,
// comprada por ela ou pelo robô). alvoPct 100/150/200/300/500 = segura até lá (999 = Infinito), sem stop; 0 = volta às regras normais.
const ARQ_SEG = () => path.join(DIR, 'segurar-manual.json');
// 27/11: 999 = Infinito (sem alvo; stop móvel a partir de +500%)
export const INFINITO = 999;
// 30/11 (pedido da Kerah): 1000 = Só manual (o robô nunca vende, nem por golpe); 1075/1100 = Recuperar: vende quando o
// preço voltar a 75% / 100% do preço de compra (para as moedas que morreram e ela não vendeu)
export const MANUAL = 1000;
export const recuperarPct = (a) => (a > MANUAL && a <= MANUAL + 100 ? a - MANUAL : 0);
export const ALVOS_SEGURAR = [0, 25, 50, 100, 150, 200, 300, 500, INFINITO, MANUAL, MANUAL + 75, MANUAL + 100]; // 08/12 (pedido da Kerah): +25% e +50% entram na lista — alvos curtos para realizar sem esperar +100%
export const nomeSegurar = (a) => (a === MANUAL ? 'Só manual (o robô não vende)' : recuperarPct(a) ? `Recuperar: vende ao voltar a ${recuperarPct(a)}% do preço de compra` : a === INFINITO ? 'Infinito' : `até +${a}%`);
// Degrau novo de queda (15, 30 ou 50) que ainda não foi avisado nesta compra; 0 = nada a avisar
export function quedaNova(M, mint, op, g) {
  const A = M[mint]?.op === op ? M[mint] : (M[mint] = { op, n: 0 }), n = g == null ? 0 : [15, 30, 50].filter((x) => g <= -x).pop() || 0;
  return n > A.n ? n : 0;
}
// 01/01/2027 11:42 (Kerah: "no que eu coloquei pra Segurar, se cair 40% da minha entrada pode vender tudo"). Vale para Segurar com alvo e Infinito; Só manual e Recuperar não.
// Moeda que JÁ estava abaixo disso quando ela escolheu Segurar não é vendida na hora (ela escolheu sabendo): só se voltar acima do limite e cair de novo. Compra com menos de
// 10 min não entra nessa exceção, para uma queda logo depois da compra não passar batida
export const STOP_SEGURAR = 30; // 13:01 (Kerah: "quero sim"): era 40. Em 186 compras guardadas com alvo de +100%: -30% deu +8,0% de média, -40% deu +6,7%
export function limiteSegurar(M, mint, op, g, { pct = STOP_SEGURAR, compraHaMs = Infinity } = {}) {
  if (g == null || !(pct > 0)) return false; const A = M[mint]?.op === op ? M[mint] : (M[mint] = { op, ja: g <= -pct && compraHaMs > 600000 }); if (g > -pct) { A.ja = false; return false; } return !A.ja;
}
export function textoQueda(sym, g, alvo) {
  const q = Math.abs(g).toFixed(0), m = alvo === MANUAL, nome = m ? 'Só manual' : 'Segurar';
  return { titulo: `✋ ${sym} caiu ${q}%`, texto: `Ela está em ${nome}: ${m ? 'o robô não vai vender' : `o robô segura até cair ${STOP_SEGURAR}% da sua entrada e aí vende tudo`}. Se quiser sair, venda você mesma ou volte para o Normal.`, log: `está em ${nome} e caiu ${q}% da entrada; avisei` };
}
// 02/01/2027 00:46 (Kerah): "coloca essa regra pra toda compra de 1 dol, robô ou manual": stop inicial de -40%, segura até +50% e depois fica solta. Vale na compra nova (até 10 min) cujo custo ficou perto de US$ 1
// (a taxa e o aluguel da conta entram no custo, por isso a faixa). Escolha dela no painel vale mais. Devolve 'marcar', 'tirar' (marca velha de outra compra, e esta não é de US$ 1) ou null
export const UM = { min: 0.75, max: 1.5, alvo: 50, stop: 40 };
export function umDolar(e, { compraAt, custo, now = Date.now(), parcial = false }) {
  if (!(custo > 0) || !(compraAt > 0) || parcial) return null; const velha = e && e.at < compraAt - 120000, um = custo >= UM.min && custo <= UM.max;
  if (e?.origem === 'volta') return !velha ? null : um && now - compraAt <= 600000 ? 'marcar' : 'tirar';
  if (e && (e.alvoPct > 0 || !velha)) return null; return um && now - compraAt <= 600000 ? 'marcar' : null;
}
export async function lerSegurar() {
  try { const j = JSON.parse(await readFile(ARQ_SEG(), 'utf8')); return j && typeof j.mints === 'object' ? j.mints : {}; } catch { return {}; }
}
export async function definirSegurar(mint, alvoPct, extra = {}) {
  if (!MINT.test(String(mint))) throw new Error('Endereço de moeda inválido');
  const m = await lerSegurar();
  if (alvoPct == null) delete m[mint];
  else {
    const a = Number(alvoPct);
    if (!ALVOS_SEGURAR.includes(a)) throw new Error('Alvo inválido');
    m[mint] = { alvoPct: a, at: Date.now(), ...extra }; // 07/12: extra = { ateHoras, origem } (compra automática)
  }
  await mkdir(DIR, { recursive: true });
  const tmp = ARQ_SEG() + '.tmp';
  await writeFile(tmp, JSON.stringify({ mints: Object.fromEntries(Object.entries(m).sort((x, y) => y[1].at - x[1].at).slice(0, 300)) }, null, 2));
  await rename(tmp, ARQ_SEG());
}
// Junta a marca da compra (perfil Segurar) com a escolha do painel. Devolve o alvo em vigor ou null (regras normais)
export function segurarDe(t, escolhas) {
  const e = escolhas?.[t.mint];
  if (e && (!t.segurar || e.at >= (t.segurar.desde || 0) - 60000 || e.alvoPct === 0)) return e.alvoPct > 0 ? { ...(t.segurar || {}), alvoPct: e.alvoPct, manual: !e.origem, ateHoras: e.ateHoras || null, desdeAt: e.at, origem: e.origem || null, stopPct: e.stopPct || null } : null;
  return t.segurar || null;
}

// 26/11 (pedido da Kerah): carteiras que ela segue, editadas pelo painel (incluir, dar apelido, excluir).
// Enquanto o arquivo não existe, vale a lista do config.json
const LIMITE_SEGUIDAS = () => Number(process.env.FARO_MAX_SEGUIDAS) || 100; // 31/12 03:01 (Kerah): era 60
// 31/12: com até 100 seguidas, as lentas (1 vez por minuto) são divididas entre as voltas do laço ao vivo, as mais atrasadas primeiro. Antes caíam todas na mesma volta
export function lentasDaVolta(lentas, ultima, agora, ms) {
  return lentas.filter((w) => agora - (ultima.get(w.endereco) || 0) >= ms).sort((a, b) => (ultima.get(a.endereco) || 0) - (ultima.get(b.endereco) || 0)).slice(0, Math.max(20, Math.ceil(lentas.length / 3)));
}
const ARQ_SEGUIR = () => path.join(DIR, 'carteiras-seguidas.json');
async function lerArqSeguir() {
  try { const j = JSON.parse(await readFile(ARQ_SEGUIR(), 'utf8')); if (Array.isArray(j.carteiras)) return j; } catch { /* sem arquivo */ }
  return null;
}
export async function lerSeguidas(padrao = []) {
  const j = await lerArqSeguir();
  if (j) return j.carteiras;
  return (padrao || []).filter((x) => x?.endereco);
}
async function gravarSeguidas(lista, incluidas) {
  await mkdir(DIR, { recursive: true });
  const antes = await lerArqSeguir();
  const tmp = ARQ_SEGUIR() + '.tmp';
  await writeFile(tmp, JSON.stringify({ carteiras: lista, incluidas: incluidas || antes?.incluidas || [] }, null, 2));
  await rename(tmp, ARQ_SEGUIR());
}
// 29/11: ligado = false deixa a carteira na lista sem seguir (pausada). Sem o campo, mantém como estava
// 29/11: avisar = true manda aviso (celular e som) quando ela compra uma moeda nova
export async function salvarSeguida(endereco, apelido, padrao = [], ligado, avisar) {
  endereco = String(endereco || '').trim();
  if (!MINT.test(endereco)) throw new Error('Endereço de carteira inválido');
  const lista = await lerSeguidas(padrao);
  const i = lista.findIndex((x) => x.endereco === endereco);
  const nome = String(apelido ?? '').trim().slice(0, 30) || (i >= 0 ? lista[i].apelido : '') || `${endereco.slice(0, 4)}...${endereco.slice(-4)}`;
  if (i >= 0) { lista[i] = { ...lista[i], apelido: nome }; if (typeof ligado === 'boolean') lista[i].ligado = ligado; if (typeof avisar === 'boolean') lista[i].avisar = avisar; }
  else { const LIM = LIMITE_SEGUIDAS(); if (lista.length >= LIM) throw new Error(`Limite de ${LIM} carteiras`); lista.push({ endereco, apelido: nome, desde: Date.now(), avisar: avisar !== false, ...(ligado === false ? { ligado: false } : {}) }); } // 30/11: carteira nova já vem com o sino ligado
  await gravarSeguidas(lista);
  return lista;
}
export async function removerSeguida(endereco, padrao = []) {
  const lista = (await lerSeguidas(padrao)).filter((x) => x.endereco !== String(endereco || '').trim());
  await gravarSeguidas(lista);
  return lista;
}
// 29/11: carteiras sugeridas pelo estudo de primeiros compradores (config seguir.incluir). Entram uma vez só:
// se a Kerah excluir pelo painel, não voltam
export async function incluirSeguidas(novas = [], padrao = []) {
  const j = await lerArqSeguir();
  const lista = j ? j.carteiras : (padrao || []).filter((x) => x?.endereco);
  const feitas = new Set(j?.incluidas || []);
  const faltam = (novas || []).filter((w) => w?.endereco && MINT.test(w.endereco) && !feitas.has(w.endereco));
  if (!faltam.length) return lista;
  for (const w of faltam) {
    const ja = lista.some((x) => x.endereco === w.endereco);
    if (!ja && lista.length >= LIMITE_SEGUIDAS()) continue; // 22/12: lista cheia: fica para quando abrir vaga (antes o limite aqui ainda era 30 e a carteira sumia sem aviso)
    feitas.add(w.endereco);
    if (!ja) lista.push({ endereco: w.endereco, apelido: String(w.apelido || '').slice(0, 30) || `${w.endereco.slice(0, 4)}...${w.endereco.slice(-4)}`, desde: Date.now(), ...(w.avisar ? { avisar: true } : {}) }); // 04/12: avisar vem do config
  }
  await gravarSeguidas(lista, [...feitas]);
  return lista;
}

// 29/11 (pedido da Kerah): moeda de carteira seguida não passa pela análise do Faro sozinha (fica "seguida").
// O botão Analisar do painel grava o pedido aqui e o robô manda a moeda para a análise de segurança na rodada seguinte
const ARQ_ANALISAR = () => path.join(DIR, 'analisar-manual.json');
// 23/12: o "Achar carteiras" usa este mesmo pedido, com o nome ACHAR no lugar do símbolo (assim o servidor do painel não
// precisa ser reiniciado). A rodada não vê esses pedidos: quem trata é scanner/achar.mjs
export const ACHAR = '#achar';
async function lerPedidos() {
  try { const j = JSON.parse(await readFile(ARQ_ANALISAR(), 'utf8')); return j && typeof j.mints === 'object' ? j.mints : {}; } catch { return {}; }
}
export async function lerAnalisar() { return Object.fromEntries(Object.entries(await lerPedidos()).filter(([, v]) => v?.simbolo !== ACHAR)); }
export async function lerPedidosAchar() { return Object.fromEntries(Object.entries(await lerPedidos()).filter(([, v]) => v?.simbolo === ACHAR)); }
export async function pedirAnalise(mint, simbolo = '') {
  if (!MINT.test(String(mint))) throw new Error('Endereço de moeda inválido');
  const m = await lerPedidos(), agora = Date.now();
  for (const [k, v] of Object.entries(m)) if (agora - (v.at || 0) > 48 * 3600000) delete m[k];
  m[mint] = { at: agora, simbolo: String(simbolo || '').slice(0, 24) };
  await mkdir(DIR, { recursive: true });
  const tmp = ARQ_ANALISAR() + '.tmp';
  await writeFile(tmp, JSON.stringify({ mints: m }, null, 2));
  await rename(tmp, ARQ_ANALISAR());
  return Object.keys(m).length;
}

// 29/11 (pedido da Kerah): chave "Buscar moedas novas" do painel. Pausada = o robô não procura nem analisa moedas novas
// (só cuida da carteira, do Radar e das análises pedidas)
const ARQ_BUSCA = () => path.join(DIR, 'busca.json');
export async function lerBusca() {
  try { const j = JSON.parse(await readFile(ARQ_BUSCA(), 'utf8')); return { pausada: j.pausada === true, at: j.at || 0 }; } catch { return { pausada: false, at: 0 }; }
}
export async function salvarBusca(pausada) {
  await mkdir(DIR, { recursive: true });
  const j = { pausada: pausada === true, at: Date.now() }, tmp = ARQ_BUSCA() + '.tmp';
  await writeFile(tmp, JSON.stringify(j));
  await rename(tmp, ARQ_BUSCA());
  return j;
}

// 30/11 (pedido da Kerah): "Acompanhando". Moedas que ela quer ver de perto (qualquer uma: reprovada, em análise, de
// carteira seguida), sem ser favorita. O robô mantém preço, velas e o sinal de Fibonacci delas atualizados
const ARQ_ACOMP = () => path.join(DIR, 'acompanhando.json');
export async function lerAcomp() {
  try { const j = JSON.parse(await readFile(ARQ_ACOMP(), 'utf8')); if (Array.isArray(j.mints)) return { mints: j.mints.filter((m) => MINT.test(m)), at: Number(j.at) || 0 }; } catch { /* sem arquivo */ }
  return { mints: [], at: 0 };
}
export async function salvarAcomp(mints) {
  if (!Array.isArray(mints)) throw new Error('Lista inválida');
  const lista = [...new Set(mints.map((m) => String(m || '').trim()).filter((m) => MINT.test(m)))].slice(-20);
  await mkdir(DIR, { recursive: true });
  const tmp = ARQ_ACOMP() + '.tmp', at = Date.now();
  await writeFile(tmp, JSON.stringify({ mints: lista, at }, null, 2));
  await rename(tmp, ARQ_ACOMP());
  return { mints: lista, at };
}

// 03/12 (pedido da Kerah): bloco de notas de cada moeda. Uma nota por moeda (até 2.000 letras), a mesma em todos
// os aparelhos. Nota vazia apaga. Fica só no servidor do painel (atrás do login do Cloudflare); o robô não lê
const ARQ_NOTAS = () => path.join(DIR, 'notas.json');
export async function lerNotas() {
  try { const j = JSON.parse(await readFile(ARQ_NOTAS(), 'utf8')); if (j && typeof j.notas === 'object') return { notas: j.notas, at: Number(j.at) || 0 }; } catch { /* sem arquivo */ }
  return { notas: {}, at: 0 };
}
export async function salvarNota(mint, texto) {
  mint = String(mint || '').trim();
  if (!MINT.test(mint)) throw new Error('Moeda inválida');
  const t = String(texto ?? '').replace(/\r\n/g, '\n').slice(0, 2000);
  const atual = await lerNotas(), at = Date.now();
  if (t.trim()) atual.notas[mint] = { t, at }; else delete atual.notas[mint];
  // guarda no máximo 500 moedas com nota (as mais antigas saem primeiro)
  const ks = Object.keys(atual.notas).sort((a, b) => (atual.notas[b].at || 0) - (atual.notas[a].at || 0));
  for (const k of ks.slice(500)) delete atual.notas[k];
  await mkdir(DIR, { recursive: true });
  const tmp = ARQ_NOTAS() + '.tmp';
  await writeFile(tmp, JSON.stringify({ notas: atual.notas, at }, null, 2));
  await rename(tmp, ARQ_NOTAS());
  return { mint, at, apagada: !t.trim() };
}

// 28/11 (pedido da Kerah): favoritas guardadas no servidor. Uma lista só para todos os aparelhos e navegadores
// (antes cada navegador tinha a sua e era preciso assinar na Phantom para o robô saber). O robô lê daqui
const ARQ_FAVS = () => path.join(DIR, 'favoritas.json');
export async function lerFavs() {
  try { const j = JSON.parse(await readFile(ARQ_FAVS(), 'utf8')); if (Array.isArray(j.mints)) return { mints: j.mints.filter((m) => MINT.test(m)), at: Number(j.at) || 0 }; } catch { /* sem arquivo */ }
  return { mints: [], at: 0 };
}
export async function salvarFavs(mints) {
  if (!Array.isArray(mints)) throw new Error('Lista inválida');
  const lista = [...new Set(mints.map((m) => String(m || '').trim()).filter((m) => MINT.test(m)))].slice(-20);
  await mkdir(DIR, { recursive: true });
  const tmp = ARQ_FAVS() + '.tmp', at = Date.now();
  await writeFile(tmp, JSON.stringify({ mints: lista, at }, null, 2));
  await rename(tmp, ARQ_FAVS());
  return { mints: lista, at };
}

// 30/11 (pedido da Kerah, caso RSI): lista negra. Carteiras de dev e de despejo de golpes anteriores.
// O robô inclui sozinho quando uma moeda do Radar ou da carteira sofre despejo; ela pode tirar uma carteira pelo painel.
// Moeda nova com dev ou dono grande nesta lista é reprovada
const ARQ_GOLPE = () => path.join(DIR, 'lista-negra.json');
export const lerGolpistas = async () => semFontes(await golpistasCrus()); // 31/12: sem as carteiras fonte (nnnL). Quem grava usa a lista inteira
async function golpistasCrus() {
  try { const j = JSON.parse(await readFile(ARQ_GOLPE(), 'utf8')); if (j && typeof j.carteiras === 'object') return j.carteiras; } catch { /* sem arquivo */ }
  return {};
}
async function gravarGolpistas(c) {
  const ord = Object.entries(c).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 3000);
  await mkdir(DIR, { recursive: true });
  const tmp = ARQ_GOLPE() + '.tmp';
  await writeFile(tmp, JSON.stringify({ carteiras: Object.fromEntries(ord), at: Date.now() }, null, 2));
  await rename(tmp, ARQ_GOLPE());
}
// novos: [{ endereco, papel: 'dev' | 'despejo', mint, sym, pct }]
export async function registrarGolpistas(novos) {
  const c = await golpistasCrus(); let n = 0; const now = Date.now();
  for (const x of novos || []) {
    if (!MINT.test(String(x.endereco || ''))) continue;
    const cur = c[x.endereco] || { papel: x.papel, moedas: [], at: now };
    if (!cur.moedas.some((m) => m.mint === x.mint)) { cur.moedas = [...cur.moedas, { mint: x.mint, sym: x.sym || '', at: now, pct: x.pct ?? null }].slice(-10); n++; }
    if (x.papel === 'dev') cur.papel = 'dev';
    cur.at = now; c[x.endereco] = cur;
  }
  if (n) await gravarGolpistas(c);
  return n;
}
export async function removerGolpista(endereco) {
  const c = await golpistasCrus();
  if (!c[endereco]) return { carteiras: c };
  delete c[endereco]; await gravarGolpistas(c);
  return { carteiras: c };
}

// 30/11: o mesmo alvo para várias moedas de uma vez (ex.: Recuperar em todas as mortas)
export async function definirSegurarLote(mints, alvoPct) {
  const a = Number(alvoPct);
  if (!ALVOS_SEGURAR.includes(a)) throw new Error('Alvo inválido');
  const m = await lerSegurar(); let n = 0;
  for (const x of (mints || []).slice(0, 150)) if (MINT.test(String(x))) { m[x] = { alvoPct: a, at: Date.now() }; n++; }
  await mkdir(DIR, { recursive: true });
  const tmp = ARQ_SEG() + '.tmp';
  await writeFile(tmp, JSON.stringify({ mints: Object.fromEntries(Object.entries(m).sort((x, y) => y[1].at - x[1].at).slice(0, 300)) }, null, 2));
  await rename(tmp, ARQ_SEG());
  return n;
}
