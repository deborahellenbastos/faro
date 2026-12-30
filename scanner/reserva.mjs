// 30/12 (Kerah, pelo celular): a chave da Helius para comprar e vender, colada num campo do painel. Vai do navegador dela direto para este servidor,
// é testada e fica num arquivo que só o robô lê. Nunca volta para a tela, não vai para o log nem para o GitHub
import { readFileSync, statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
const DIR = () => process.env.FARO_PUSH_DIR || '/var/lib/faro', ARQ = () => path.join(DIR(), 'rpc-reserva.json');
let lido = { m: -1, j: null };
function arquivo() { try { const m = statSync(ARQ()).mtimeMs; if (m !== lido.m) lido = { m, j: JSON.parse(readFileSync(ARQ(), 'utf8')) }; return lido.j; } catch { return null; } }
export const reserva = () => process.env.SOLANA_RPC_URL_2 || arquivo()?.url || null;
export const estado = () => ({ tem: !!reserva(), at: arquivo()?.at || null });
// Aceita a chave sozinha ou o endereço inteiro, só da Helius (o servidor não chama endereço de outro lugar)
export function endereco(texto) {
  const t = String(texto || '').trim(); if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(t)) return `https://mainnet.helius-rpc.com/?api-key=${t}`;
  let u = null; try { u = new URL(t); } catch { /* cai no erro */ }
  if (u?.protocol === 'https:' && !u.username && !u.port && /^(mainnet|beta)\.helius-rpc\.com$/.test(u.hostname) && /^[\w-]{20,80}$/.test(u.searchParams.get('api-key') || '')) return `https://${u.hostname}/?api-key=${u.searchParams.get('api-key')}`;
  throw new Error('Não reconheci a chave. Cole a chave da Helius ou o endereço que começa com https://mainnet.helius-rpc.com');
}
export async function salvar(texto, { buscar = fetch, agora = Date.now() } = {}) {
  const url = endereco(texto); let r = null, j = null;
  try { r = await buscar(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestBlockhash', params: [] }), signal: AbortSignal.timeout(12000) }); j = await r.json().catch(() => null); } catch { throw new Error('Não consegui falar com a Helius agora. Tente de novo em 1 minuto'); }
  if (!r.ok || !j?.result) throw new Error(r.status === 401 || r.status === 403 ? 'A Helius recusou esta chave. Confira se copiou inteira' : r.status === 429 ? 'A Helius respondeu que esta chave está no limite' : `A Helius respondeu com erro (${r.status})`);
  await mkdir(DIR(), { recursive: true }); const t = `${ARQ()}.${process.pid}.tmp`; await writeFile(t, JSON.stringify({ url, at: agora }), { mode: 0o600 }); await rename(t, ARQ()); return estado();
}
export async function remover() { await rm(ARQ(), { force: true }); lido = { m: -1, j: null }; return estado(); }

// 30/12 (Kerah: "pode fazer a mesma coisa pra chave da Dexploit?"): a que ela cola no painel vale no lugar da que está no servidor; removida, volta a de lá
const ARQ_DEX = () => path.join(process.env.FARO_PUSH_DIR || process.env.FARO_ESTADO || '/var/lib/faro', 'dexploit-chave.json'); let dex = { a: null, m: -1, j: null };
function lerDex() { const a = ARQ_DEX(); try { const m = statSync(a).mtimeMs; if (m !== dex.m || a !== dex.a) dex = { a, m, j: JSON.parse(readFileSync(a, 'utf8')) }; return dex.j; } catch { return null; } }
export const chaveDex = () => lerDex()?.chave || null;
export const estadoDex = () => { const j = lerDex(); return { tem: !!j?.chave, at: j?.at || null, saldo: j?.saldo ?? null }; };
export async function salvarDex(texto, { buscar = fetch, agora = Date.now() } = {}) {
  const chave = String(texto || '').trim(); if (!/^[\w-]{16,200}$/.test(chave)) throw new Error('Não reconheci a chave. Cole a chave da Dexploit inteira, sem espaços'); let r = null, j = null;
  try { r = await buscar('https://api.dexploit.dev/credits', { headers: { 'X-API-Key': chave }, signal: AbortSignal.timeout(15000) }); j = await r.json().catch(() => null); } catch { throw new Error('Não consegui falar com a Dexploit agora. Tente de novo em 1 minuto'); }
  if (!r.ok || !j || typeof j !== 'object') throw new Error(r.status === 401 || r.status === 403 ? 'A Dexploit recusou esta chave. Confira se copiou inteira' : `A Dexploit respondeu com erro (${r.status})`);
  const a = ARQ_DEX(), t = `${a}.${process.pid}.tmp`; await mkdir(path.dirname(a), { recursive: true }); await writeFile(t, JSON.stringify({ chave, at: agora, saldo: Number.isFinite(j.monthly_remaining) ? j.monthly_remaining : null }), { mode: 0o600 }); await rename(t, a); return estadoDex();
}
export async function removerDex() { await rm(ARQ_DEX(), { force: true }); return estadoDex(); }
