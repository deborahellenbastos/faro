// Ponto de entrada: o GitHub roda este arquivo a cada 5 minutos.
import { readFile, writeFile, mkdir, rm, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as api from './api.mjs';
import { runOnce } from './run.mjs';
import { createTrader } from './trader.mjs';
import { encrypt, decrypt } from './vault.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfgPath = path.join(root, 'config.json');
const plainPath = path.join(root, 'docs', 'data.json');
const vaultPath = path.join(root, 'docs', 'data.enc.json');
// 30/11: o estado COMPLETO do robô fica no disco do servidor; o data.enc.json (o que o painel baixa) pode ir mais enxuto
const estadoDir = process.env.FARO_ESTADO || process.env.FARO_PUSH_DIR || '/var/lib/faro';
const fullPath = path.join(estadoDir, 'estado-completo.enc.json');

const cfg = JSON.parse(await readFile(cfgPath, 'utf8'));

// 03/12 (pedido da Kerah): laço "ao vivo" das carteiras seguidas (scanner/ao-vivo.mjs), a cada 15 s, separado da rodada.
// A rodada só confere se ele está de pé e, se não estiver, sobe de novo (assim não precisa reiniciar o serviço do robô).
// Para desligar: FARO_AOVIVO=0 no ambiente do robô
if (!process.env.GITHUB_ACTIONS && process.env.FARO_AOVIVO !== '0') {
  try {
    const { spawn } = await import('node:child_process');
    const { openSync, readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(estadoDir, { recursive: true });
    const pidArq = path.join(estadoDir, 'ao-vivo.pid');
    let vivo = false;
    try { const pid = Number(readFileSync(pidArq, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; } } catch { /* não está rodando */ }
    // 06/12: código do laço mudou depois que ele subiu (ex.: compra automática das carteiras): reinicia na hora
    try {
      const { statSync } = await import('node:fs');
      const subiu = statSync(pidArq).mtimeMs;
      const mudou = ['ao-vivo.mjs', 'copia-kerah.mjs', 'hoje.mjs', 'achar.mjs', 'criterio.mjs', 'carteira-historico.mjs', 'vencedoras.mjs', 'bloqueio.mjs', 'seguir-auto.mjs', 'trader.mjs', 'reserva.mjs', 'api.mjs', 'analyze.mjs', 'forca.mjs', 'dev-rede.mjs', 'prova.mjs', 'push.mjs', 'manual.mjs', 'golpes-auto.mjs', 'teste-base.mjs'].some((f) => statSync(path.join(root, 'scanner', f)).mtimeMs > subiu);
      if (vivo && mudou) { process.kill(Number(readFileSync(pidArq, 'utf8')), 'SIGTERM'); vivo = false; console.log('Carteiras ao vivo: código novo, reiniciando o laço'); }
    } catch { /* sem pid ainda */ }
    if (!vivo) {
      const logArq = process.env.FARO_LOG || (process.env.FARO_LAB ? '/var/log/faro-lab/robo.log' : '/var/log/faro/robo.log'); // 10/12: no laboratório ia para o log do robô principal
      let fd = 'ignore'; try { fd = openSync(logArq, 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'ao-vivo.mjs'), '3600'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env });
      p.unref(); writeFileSync(pidArq, String(p.pid));
      console.log(`Carteiras ao vivo: laço ligado (pid ${p.pid})`);
    }
  } catch (e) { console.log(`Carteiras ao vivo: não subiu (${e.message})`); }
}
// 30/12: o painel é outro serviço e só lia código novo com um restart no terminal, que ela não tem no celular. Os dois rodam no mesmo usuário: se o
// painel subiu antes do código novo, ele é encerrado aqui e o systemd liga de novo sozinho. As próximas mudanças o próprio painel percebe
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB) { try { const { religarPainel } = await import('./religar-painel.mjs'); religarPainel(root, console.log); } catch (e) { console.log(`Painel: ${e.message}`); } }
// 14/12 (pedido da Kerah): teste único da Base firme com gráficos reais. Roda solto, uma vez por data em config forca.testeBase
if (!process.env.GITHUB_ACTIONS) {
  try {
    const { spawn } = await import('node:child_process');
    const { readFileSync, existsSync, writeFileSync, mkdirSync } = await import('node:fs');
    const st = JSON.parse(readFileSync(path.join(root, 'config.json'), 'utf8'))?.forca?.testeBase;
    const marca = path.join(estadoDir, 'teste-base.marca');
    if (st && (!existsSync(marca) || readFileSync(marca, 'utf8') !== st)) {
      mkdirSync(estadoDir, { recursive: true }); writeFileSync(marca, st);
      spawn(process.execPath, [path.join(root, 'scanner', 'teste-base.mjs'), st], { cwd: root, detached: true, stdio: 'ignore', env: process.env }).unref();
      console.log('Teste da Base firme: começou (leva uns 5 min)');
    }
  } catch (e) { console.log(`Teste da Base firme: não começou (${e.message})`); }
}
// 14/12 (pedido da Kerah, etapa 1 dos robôs por passo): trabalhador de análise (scanner/analista.mjs). Faz a análise do
// dev e da rede de carteiras pedida pelo sinal, fora do laço ao vivo, pela fila. Mesmo esquema do laço ao vivo: a rodada
// só confere se ele está de pé e reinicia quando o código muda. Para desligar: FARO_ANALISTA=0
if (!process.env.GITHUB_ACTIONS && process.env.FARO_ANALISTA !== '0') {
  try {
    const { spawn } = await import('node:child_process');
    const { openSync, readFileSync, writeFileSync, mkdirSync, statSync } = await import('node:fs');
    mkdirSync(estadoDir, { recursive: true });
    const pidArq = path.join(estadoDir, 'analista.pid');
    let vivo = false;
    try { const pid = Number(readFileSync(pidArq, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; } } catch { /* não está rodando */ }
    try {
      const subiu = statSync(pidArq).mtimeMs;
      const mudou = ['analista.mjs', 'analyze.mjs', 'bloqueio.mjs', 'forca.mjs', 'dev-rede.mjs', 'api.mjs', 'golpes-auto.mjs', 'manual.mjs', 'teste-base.mjs'].some((f) => statSync(path.join(root, 'scanner', f)).mtimeMs > subiu);
      if (vivo && mudou) { process.kill(Number(readFileSync(pidArq, 'utf8')), 'SIGTERM'); vivo = false; console.log('Analista: código novo, reiniciando'); }
    } catch { /* sem pid ainda */ }
    if (!vivo) {
      const logArq = process.env.FARO_LOG || (process.env.FARO_LAB ? '/var/log/faro-lab/robo.log' : '/var/log/faro/robo.log');
      let fd = 'ignore'; try { fd = openSync(logArq, 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'analista.mjs'), '3600'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env });
      p.unref(); writeFileSync(pidArq, String(p.pid));
      console.log(`Analista: trabalhador de análise ligado (pid ${p.pid})`);
    }
  } catch (e) { console.log(`Analista: não subiu (${e.message})`); }
}
// 23/12 (Kerah): categorias ⭐ e 💎 (scanner/diamante.mjs), uma passada por hora num processo à parte. Mede até 15 carteiras por
// dia no Dexploit e reclassifica todas com a cópia simulada mais nova
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, statSync, writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(estadoDir, { recursive: true }); const a = path.join(estadoDir, 'categorias.at'); let ult = 0; try { ult = statSync(a).mtimeMs; } catch { /* primeira vez */ }
    if (Date.now() - ult > 3600000) { writeFileSync(a, String(Date.now())); let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      spawn(process.execPath, [path.join(root, 'scanner', 'diamante.mjs'), 'rodar'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }).unref(); }
  } catch (e) { console.log(`Categorias: não rodaram (${e.message})`); }
}
// 24/12 (Kerah): busca automática de carteiras (scanner/busca.mjs), de hora em hora num processo à parte. Para desligar:
// "buscaCarteiras": { "ligado": false } no config.json
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB && cfg.buscaCarteiras && cfg.buscaCarteiras.ligado !== false) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, statSync, writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(estadoDir, { recursive: true }); const a = path.join(estadoDir, 'busca-carteiras.at'); let ult = 0; try { ult = statSync(a).mtimeMs; } catch { /* primeira vez */ }
    if (Date.now() - ult > (cfg.buscaCarteiras.aCadaMin || 60) * 60000) { writeFileSync(a, String(Date.now())); let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      spawn(process.execPath, [path.join(root, 'scanner', 'busca.mjs'), 'rodar'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }).unref(); }
  } catch (e) { console.log(`Busca de carteiras: não rodou (${e.message})`); }
}
// 30/12 (Kerah): teste do jeito dela de comprar nas moedas guardadas (scanner/meu-jeito.mjs). Não compra nada. Roda uma vez, num processo à parte, e
// continua de onde parou se cair. Para desligar: "meuJeito": { "teste": false } no config.json
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB && cfg.meuJeito?.teste !== false) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(estadoDir, { recursive: true }); const pidArq = path.join(estadoDir, 'meu-jeito.pid'); let vivo = false, pronto = false, qual = 'rodar';
    try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ }
    if (pronto) { qual = 'rodar2'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito2.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 14:30: teste da compra durante a 2ª verde
    if (pronto) { qual = 'rodar3'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito3.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 16:45: teste do volume forte
    if (pronto) { qual = 'rodar4'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito4.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 17:01: moeda que caiu mais de 60% e explodiu
    if (pronto) { qual = 'rodar5'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito5.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 17:15: folga do stop móvel
    if (pronto) { qual = 'rodar6'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito6.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 23:00: padrão das que perderam
    if (pronto) { qual = 'rodar7'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito7.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 31/12 16:34: pedaço que corre e volta depois de cair mais de 60%
    if (pronto) { qual = 'rodar8'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito8.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 01/01 11:02: formato de U no gráfico de 5 min
    if (pronto) { qual = 'rodar9'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito9.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 01/01 11:19: a entrada de hoje nas moedas boas mais velhas
    if (pronto) { qual = 'rodar10'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito10.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 01/01 12:04: quantas voltam depois de cair, e até onde vale segurar
    if (pronto) { qual = 'rodar11'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito11.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 01/01 12:12: limite folgado na moeda com menos de 10 min
    if (pronto) { qual = 'rodar12'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito12.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 01/01 12:40: queda mínima maior antes da entrada
    if (pronto) { qual = 'rodar13'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito13.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 01/01 15:19: reentrada rápida depois do stop
    if (pronto) { qual = 'rodar14'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito14.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 01/01 18:00: compra armada por mais minutos
    if (pronto) { qual = 'rodar15'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito15.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 01/01 19:15: quais compras cortar
    if (pronto) { qual = 'rodar16'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito16.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 01/01 20:57: queda de 60% por pavio ou fechamento
    if (pronto) { qual = 'rodar17'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito17.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 02/01 00:14: caiu 60% e voltou perto do topo
    if (pronto) { qual = 'rodar18'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito18.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 02/01 00:44: limite de 25% acima da 1ª verde
    if (pronto) { qual = 'rodar21'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito21.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 02/01 07:16: tempo até a moeda ruim morrer (passa na frente do 19, que continua de onde parou)
    if (pronto) { qual = 'rodar22'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito22.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 02/01 07:16: tempo até a moeda ruim morrer (passa na frente do 19, que continua de onde parou)
    if (pronto) { qual = 'rodar19'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'meu-jeito19.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } } // 02/01 06:53: vermelhas seguidas
    // 01/01 22:10: os padrões nas 60 campeãs, uma vez só (uns 5 min)
    { const fs = await import('node:fs'), t = path.join(estadoDir, 'estudo-tops.json'), pt = path.join(estadoDir, 'estudo-tops.pid'); let ha = Infinity; try { ha = Date.now() - fs.statSync(pt).mtimeMs; } catch { /* nunca rodou */ } if (!fs.existsSync(t) && ha > 15 * 60000) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ } const p = spawn(process.execPath, [path.join(root, 'scanner', 'estudo-velas.mjs'), 'tops'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(pt, String(p.pid)); } }
    // 02/01 00:12 (Kerah): baleias em 15 dias de tops, não só em 4 (estudo-baleias.mjs). Tenta de novo a cada 30 min até ler tudo
    { const fs = await import('node:fs'), pt = path.join(estadoDir, 'estudo-baleias.pid'); let ha = Infinity, ok = false; try { ok = JSON.parse(readFileSync(path.join(estadoDir, 'estudo-baleias.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } try { ha = Date.now() - fs.statSync(pt).mtimeMs; } catch { /* nunca rodou */ } if (!ok && ha > 30 * 60000) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ } const p = spawn(process.execPath, [path.join(root, 'scanner', 'estudo-baleias.mjs')], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(pt, String(p.pid)); } }
    // 01/01 21:45 (Kerah): acabou a fila dos testes, começa o estudo dos padrões de candle (estudo-velas.mjs)
    if (pronto) { qual = 'estudo'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'estudo-velas.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } }
    if (pronto) { qual = 'entradas'; pronto = false; try { pronto = JSON.parse(readFileSync(path.join(estadoDir, 'estudo-entradas.json'), 'utf8')).pronto === true; } catch { /* ainda não rodou */ } }
    if (!pronto) { try { const pid = Number(readFileSync(pidArq, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; if ((await import('node:fs')).statSync(path.join(root, 'scanner', 'meu-jeito.mjs')).mtimeMs > (await import('node:fs')).statSync(pidArq).mtimeMs) { process.kill(pid, 'SIGTERM'); vivo = false; } } } catch { /* parado */ } }
    if (!pronto && !vivo) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', ['estudo', 'entradas'].includes(qual) ? 'estudo-velas.mjs' : 'meu-jeito.mjs'), qual === 'estudo' ? 'rodar' : qual], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(pidArq, String(p.pid)); }
  } catch (e) { console.log(`Teste do jeito dela: não rodou (${e.message})`); }
}
// 31/12 18:48 (Kerah): aba Ranking (scanner/ranking.mjs). Só leitura, um processo por vez, vive 9 min e é religado aqui. Desligar: "ranking": { "ligado": false }
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB && cfg.ranking?.ligado !== false) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, readFileSync, writeFileSync } = await import('node:fs'); const a = path.join(estadoDir, 'ranking.pid'); let vivo = false;
    try { const pid = Number(readFileSync(a, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; } } catch { /* parado */ }
    if (!vivo) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'ranking.mjs'), 'rodar'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(a, String(p.pid)); }
  } catch (e) { console.log(`Ranking: não subiu (${e.message})`); }
}
// 01/01/2027 19:05: custo de verdade das compras do perfil Kerah, lido uma vez da blockchain (scanner/custo-real.mjs)
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB && process.env.FARO_WALLET) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, readFileSync, writeFileSync } = await import('node:fs'); const a = path.join(estadoDir, 'custo-real.pid'); let feito = false;
    try { const j = JSON.parse(readFileSync(path.join(estadoDir, 'custo-real.json'), 'utf8')); feito = j.pronto === true || Date.now() - j.at < 600000; } catch { /* ainda não rodou */ } try { const pid = Number(readFileSync(a, 'utf8')); if (pid > 0) { process.kill(pid, 0); feito = true; } } catch { /* parado */ }
    if (!feito) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'custo-real.mjs'), 'rodar'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(a, String(p.pid)); }
  } catch (e) { console.log(`custo real: não rodou (${e.message})`); }
}
// 01/01/2027 21:25 (Kerah, FROQ): vigia das moedas paradas da Análise (scanner/despertar.mjs). Só leitura, vive 9 min e é religado aqui. Desligar: "despertar": { "ligado": false }
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB && cfg.despertar?.ligado !== false) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, readFileSync, writeFileSync } = await import('node:fs'); const a = path.join(estadoDir, 'despertar.pid'); let vivo = false;
    try { const pid = Number(readFileSync(a, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; } } catch { /* parado */ }
    if (!vivo) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'despertar.mjs'), 'rodar'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(a, String(p.pid)); }
  } catch (e) { console.log(`despertar: não subiu (${e.message})`); }
}
// 01/01/2027 16:11 (Kerah): mede as moedas lançadas no sir.computer (scanner/sir.mjs). Só leitura, mesmo esquema do Ranking. Desligar: "sir": { "ligado": false }
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB && cfg.sir?.ligado !== false) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, readFileSync, writeFileSync } = await import('node:fs'); const a = path.join(estadoDir, 'sir.pid'); let vivo = false;
    try { const pid = Number(readFileSync(a, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; } } catch { /* parado */ }
    if (!vivo) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'sir.mjs'), 'rodar'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(a, String(p.pid)); }
  } catch (e) { console.log(`sir.computer: não subiu (${e.message})`); }
}
// 01/01/2027 16:42 (Kerah): teste da onda (scanner/onda.mjs), 10 compras de US$ 1 de verdade. Fica de pé para vender nas metas. Código novo: pede para sair e só sobe outro quando o antigo morreu
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, readFileSync, writeFileSync, mkdirSync, statSync } = await import('node:fs'); mkdirSync(estadoDir, { recursive: true }); const a = path.join(estadoDir, 'onda.pid'); let vivo = false, velho = 0;
    try { const pid = Number(readFileSync(a, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; if (['onda.mjs', 'trader.mjs', 'api.mjs', 'manual.mjs', 'trail-vivo.mjs'].some((f) => statSync(path.join(root, 'scanner', f)).mtimeMs > statSync(a).mtimeMs)) { process.kill(pid, 'SIGTERM'); vivo = false; velho = pid; console.log('Onda: código novo, reiniciando'); } } } catch { /* não está rodando */ } // 17:40 (POOP): o novo sobe na mesma hora e espera o antigo sair. Antes só subia na rodada seguinte e perdeu a venda em +300%
    let abertasO = false; try { abertasO = (JSON.parse(readFileSync(path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'onda.json'), 'utf8')).compras || []).some((x) => x.ok && !x.fim && !x.solta); } catch { /* ainda não comprou */ }
    if (!vivo && (cfg.onda?.ligado !== false || abertasO)) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'onda.mjs'), 'rodar', String(velho)], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(a, String(p.pid)); console.log(`Onda: de pé (pid ${p.pid})`); }
  } catch (e) { console.log(`Onda: não subiu (${e.message})`); }
}
// 30/12 21:30 (Kerah): refaz as compras de verdade do perfil com outras folgas do stop móvel (scanner/sombra.mjs). Só conta, a cada 30 min
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, writeFileSync, statSync } = await import('node:fs'); const a = path.join(estadoDir, 'sombra.at'); let ult = 0; try { ult = statSync(a).mtimeMs; } catch { /* primeira vez */ }
    if (Date.now() - ult > 30 * 60000) { writeFileSync(a, String(Date.now())); let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      spawn(process.execPath, [path.join(root, 'scanner', 'sombra.mjs'), 'rodar'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }).unref(); }
  } catch (e) { console.log(`Sombra das saídas: não rodou (${e.message})`); }
}
// 30/12 23:53 (Kerah): farejadoras (scanner/farejadora.mjs), quanto as moedas de cada carteira renderiam com a entrada dela. Só mede, de hora em hora (a cada
// 10 min enquanto a 1ª leitura não termina). Desligar: "farejadora": { "ligado": false }
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB && cfg.farejadora?.ligado !== false) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, readFileSync, writeFileSync, statSync } = await import('node:fs'); const a = path.join(estadoDir, 'farejadora.at'); let ult = 0, falta = true; try { ult = statSync(a).mtimeMs; } catch { /* primeira vez */ }
    try { falta = JSON.parse(readFileSync(path.join(root, 'docs', 'farejadora.json'), 'utf8')).faltam > 0; } catch { /* primeira vez */ }
    if (Date.now() - ult > (falta ? 10 : 60) * 60000) { writeFileSync(a, String(Date.now())); let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      spawn(process.execPath, [path.join(root, 'scanner', 'farejadora.mjs'), 'rodar'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }).unref(); }
  } catch (e) { console.log(`Farejadoras: não rodou (${e.message})`); }
}
// 30/12 (Kerah): perfil Meu jeito (scanner/jeito.mjs), compra de verdade. Fica de pé sempre, mas só compra com o perfil escolhido e a Compra auto ligada.
// Código novo: pede para sair (termina a volta) e só sobe outro quando o antigo morreu, para nunca haver dois comprando. Desligar: "meuJeito": { "ligado": false }
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB && cfg.meuJeito?.ligado !== false) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, readFileSync, writeFileSync, mkdirSync, statSync } = await import('node:fs');
    mkdirSync(estadoDir, { recursive: true }); const pidArq = path.join(estadoDir, 'jeito.pid'); let vivo = false;
    try { const pid = Number(readFileSync(pidArq, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; if (['jeito.mjs', 'boas.mjs', 'fontes-teste.mjs', 'copia.mjs', 'ensaio.mjs', 'barradas.mjs', 'meu-jeito.mjs', 'trader.mjs', 'api.mjs', 'forca.mjs', 'bloqueio.mjs'].some((f) => statSync(path.join(root, 'scanner', f)).mtimeMs > statSync(pidArq).mtimeMs)) { process.kill(pid, 'SIGTERM'); console.log('Meu jeito: código novo, reiniciando'); /* 02/01 00:39 (Kerah: "o robô não tá comprando"): antes o novo só subia na rodada seguinte, e cada atualização deixava o robô uns 3 min sem comprar. Agora espera o antigo sair (até 40 s) e sobe na hora; se ele não sair, fica para a próxima rodada, para nunca haver dois comprando */ for (let k = 0; k < 80 && vivo; k++) { await new Promise((r) => setTimeout(r, 500)); try { process.kill(pid, 0); } catch { vivo = false; } } } } } catch { /* não está rodando */ }
    if (!vivo) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'jeito.mjs'), 'rodar'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(pidArq, String(p.pid)); console.log(`Meu jeito: de pé (pid ${p.pid})`); }
  } catch (e) { console.log(`Meu jeito: não subiu (${e.message})`); }
}
// 23/12 (Kerah): vigias do grupo BANTHROPIC e da ECHO/MiaoMiao (scanner/vigias.mjs). Mesmo esquema: a rodada só confere se
// está de pé. Para desligar: "vigias": { "ligado": false } no config.json. Não roda no laboratório (avisaria em dobro)
if (!process.env.GITHUB_ACTIONS && !process.env.FARO_LAB && cfg.vigias && cfg.vigias.ligado !== false) {
  try {
    const { spawn } = await import('node:child_process'); const { openSync, readFileSync, writeFileSync, mkdirSync, statSync } = await import('node:fs');
    mkdirSync(estadoDir, { recursive: true }); const pidArq = path.join(estadoDir, 'vigias.pid'); let vivo = false;
    try { const pid = Number(readFileSync(pidArq, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; if (['vigias.mjs', 'bons.mjs', 'api.mjs', 'bloqueio.mjs', 'push.mjs'].some((f) => statSync(path.join(root, 'scanner', f)).mtimeMs > statSync(pidArq).mtimeMs)) { process.kill(pid, 'SIGTERM'); vivo = false; console.log('Vigias: código novo, reiniciando'); } } } catch { /* não está rodando */ }
    if (!vivo) { let fd = 'ignore'; try { fd = openSync(process.env.FARO_LOG || '/var/log/faro/robo.log', 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'vigias.mjs'), '3600'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env }); p.unref(); writeFileSync(pidArq, String(p.pid)); console.log(`Vigias: ligadas (pid ${p.pid})`); }
  } catch (e) { console.log(`Vigias: não subiram (${e.message})`); }
}
// 10/12 (pedido da Kerah): laço "recém-lançadas" (scanner/nascimentos.mjs) — moedas que acabam de nascer
// na pump.fun, para a área nova do painel. Mesmo esquema do ao vivo: a rodada só confere se ele está de pé.
// Para desligar: "nascimentos": { "ligado": false } no config.json ou FARO_NASC=0 no ambiente do robô
if (!process.env.GITHUB_ACTIONS && process.env.FARO_NASC !== '0' && cfg.nascimentos?.ligado !== false) {
  try {
    const { spawn } = await import('node:child_process');
    const { openSync, readFileSync, writeFileSync, mkdirSync, statSync } = await import('node:fs');
    mkdirSync(estadoDir, { recursive: true });
    const pidArq = path.join(estadoDir, 'nascimentos.pid');
    let vivo = false;
    try { const pid = Number(readFileSync(pidArq, 'utf8')); if (pid > 0) { process.kill(pid, 0); vivo = true; } } catch { /* não está rodando */ }
    try {
      const subiu = statSync(pidArq).mtimeMs;
      if (vivo && ['nascimentos.mjs', 'bons.mjs', 'api.mjs', 'analyze.mjs', 'bloqueio.mjs', 'manual.mjs', 'push.mjs'].some((f) => statSync(path.join(root, 'scanner', f)).mtimeMs > subiu)) { process.kill(Number(readFileSync(pidArq, 'utf8')), 'SIGTERM'); vivo = false; console.log('Recém-lançadas: código novo, reiniciando o laço'); }
    } catch { /* sem pid ainda */ }
    if (vivo) {
      // Laço de pé mas o arquivo parado há +10 min = travou sem morrer (aconteceu em 10/12: a aba
      // ficou congelada com moedas de 6 h). Derruba para subir de novo na mesma rodada.
      try { const arqN = path.join(process.env.FARO_PUSH_DIR || '/var/lib/faro', 'nascimentos.json'); if (Date.now() - statSync(arqN).mtimeMs > 600000) { process.kill(Number(readFileSync(pidArq, 'utf8')), 'SIGTERM'); vivo = false; console.log('Recém-lançadas: arquivo parado há +10 min, reiniciando o laço'); } } catch { /* sem arquivo ainda: o laço pode estar subindo */ }
    }
    if (!vivo) {
      const logArq = process.env.FARO_LOG || (process.env.FARO_LAB ? '/var/log/faro-lab/robo.log' : '/var/log/faro/robo.log'); // 10/12: no laboratório ia para o log do robô principal
      let fd = 'ignore'; try { fd = openSync(logArq, 'a'); } catch { /* sem log */ }
      const p = spawn(process.execPath, [path.join(root, 'scanner', 'nascimentos.mjs'), '3600'], { cwd: root, detached: true, stdio: ['ignore', fd, fd], env: process.env });
      p.unref(); writeFileSync(pidArq, String(p.pid));
      console.log(`Recém-lançadas: laço ligado (pid ${p.pid})`);
    }
  } catch (e) { console.log(`Recém-lançadas: não subiu (${e.message})`); }
}
// O endereço da carteira vem dos Secrets do GitHub (FARO_WALLET), para não ficar público no config.json
const walletSecret = (process.env.FARO_WALLET || '').trim();
const password = process.env.FARO_SENHA || '';
// Trava de segurança: sem senha, a carteira não é usada (senão seus dados iriam para um arquivo público)
if (walletSecret && !password) console.error('Carteira configurada, mas falta o secret FARO_SENHA. A carteira será ignorada até a senha existir.');
if (walletSecret && password) cfg.carteira = { ...(cfg.carteira || {}), enderecoPublico: walletSecret };
else cfg.carteira = { enderecoPublico: '' };

// Estado da rodada anterior
let state = {};
let salt;
if (password) {
  // o estado completo do servidor e o do painel: vale o mais novo (o do painel pode ser mais novo se o robô rodou no GitHub)
  let melhor = null;
  for (const arq of [fullPath, vaultPath]) {
    try {
      const file = JSON.parse(await readFile(arq, 'utf8'));
      const st = decrypt(file, password);
      if (!melhor || (st.updatedAt || 0) > (melhor.st.updatedAt || 0)) melhor = { st, salt: file.salt };
    } catch (e) {
      if (arq === vaultPath && e.code !== 'ENOENT' && !melhor) console.error('Não consegui abrir o cofre com a senha atual (senha trocada?). Começando do zero.');
    }
  }
  if (melhor) { state = melhor.st; salt = melhor.salt; }
}
if (!state.tokens) { try { state = JSON.parse(await readFile(plainPath, 'utf8')); } catch { /* primeira rodada */ } }

// 17/11: a releitura do histórico (v4) apagou as compras/vendas antigas (o RPC só devolve as ~100 últimas transações).
// Recupera as operações da última versão salva com o formato anterior (v3), guardada no histórico do git, e junta.
if (password && state.wallet?.v === 4 && !state.wallet.v3merged) {
  try {
    const { execSync } = await import('node:child_process');
    const commits = execSync('git log --format=%H -n 80 -- docs/data.enc.json', { cwd: root }).toString().trim().split('\n').filter(Boolean);
    for (const c of commits) {
      let old;
      try { old = decrypt(JSON.parse(execSync(`git show ${c}:docs/data.enc.json`, { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString()), password); } catch { continue; }
      if (old?.wallet?.v !== 3 || !Array.isArray(old.wallet.ops) || old.wallet.address !== state.wallet.address) continue;
      const have = new Set(state.wallet.ops.map((o) => o.sig + o.mint));
      const add = old.wallet.ops.filter((o) => !have.has(o.sig + o.mint));
      state.wallet.ops = [...add, ...state.wallet.ops].sort((a, b) => a.at - b.at).slice(-1500);
      state.wallet.v3merged = true;
      console.log(`Carteira: recuperei ${add.length} compras/vendas antigas da versão salva ${c.slice(0, 7)}`);
      break;
    }
  } catch (e) { console.error(`Não consegui recuperar o histórico antigo: ${e.message}`); }
}

const trader = await createTrader(cfg, (m, e) => (e ? console.error : console.log)(m));
state = await runOnce({ api, cfg, state, trader });
// O painel mostra os limites usados; o endereço da carteira não vai junto
state.config = { ...cfg, carteira: { conectada: !!cfg.carteira?.enderecoPublico } };
// Caderno de lições (licoes.json): vai junto para o painel, criptografado como o resto
try { state.licoes = JSON.parse(await readFile(path.join(root, 'licoes.json'), 'utf8')).licoes || []; } catch { state.licoes = state.licoes || []; }

// 30/11 (verificação geral): de onde vem o tamanho dos dados que o painel baixa (5,5 MB criptografados). Uma linha por hora
try {
  if (new Date().getMinutes() < 3 || process.env.FARO_TAMANHO) {
    const kb = (x) => Math.round(Buffer.byteLength(JSON.stringify(x ?? null)) / 1024);
    const top = Object.keys(state).map((k) => [k, kb(state[k])]).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const porStatus = {}, campos = {};
    for (const t of Object.values(state.tokens || {})) {
      porStatus[t.status] = (porStatus[t.status] || 0) + kb(t);
      for (const [k, v] of Object.entries(t)) if (v && typeof v === 'object') campos[k] = (campos[k] || 0) + Buffer.byteLength(JSON.stringify(v));
    }
    const cTop = Object.entries(campos).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${Math.round(v / 1024)}`);
    console.log(`Tamanho dos dados (KB, sem compactar): ${top.map(([k, v]) => `${k} ${v}`).join(', ')} | moedas por status: ${Object.entries(porStatus).map(([k, v]) => `${k} ${v}`).join(', ')} | campos das moedas: ${cTop.join(', ')}`);
  }
} catch (e) { console.error(`Tamanho dos dados: ${e.message}`); }

await mkdir(path.dirname(plainPath), { recursive: true });
if (password) {
  // A chave da Jupiter (secret JUPITER_API_KEY) vai junto, só dentro do arquivo criptografado:
  // o painel usa ela nas ordens limite sem você precisar colar em cada aparelho.
  const jup = (process.env.JUPITER_API_KEY || '').trim();
  // 30/11 (pedido da Kerah): no painel, as moedas que só vieram das carteiras seguidas ficam 15 min depois da última
  // compra ou venda (1 h se for de carteira com sino ligado, para o aviso ainda abrir a moeda). O robô guarda mais tempo
  // para ele mesmo (vendas, gráfico). Moeda que você tem, acompanha, favoritou ou pediu análise não sai
  const agoraX = Date.now(), sino = new Set(state.sinoCarteiras || []);
  const janela = (cfg.seguir?.painelMinutos ?? 15) * 60000, janelaSino = (cfg.seguir?.painelMinutosSino ?? 60) * 60000;
  const tokensPainel = {}; let fora = 0;
  for (const [m, t] of Object.entries(state.tokens || {})) {
    if (t.status === 'seguida' && !t.held && !t.acompanhada && !t.favorita && !t.analisePedida) {
      const evs = t.seguidaEv || (t.seguida ? [t.seguida] : []);
      const ult = Math.max(0, ...evs.map((x) => x.at || 0));
      const lim = evs.some((x) => sino.has(x.carteira)) ? janelaSino : janela;
      if (agoraX - ult > lim) { fora++; continue; }
    }
    tokensPainel[m] = t;
  }
  if (fora) console.log(`Painel: ${fora} moedas antigas das carteiras seguidas ficaram só no robô (mais de ${janela / 60000} min)`);
  const out = { ...state, tokens: tokensPainel, ...(jup ? { jupKey: jup } : {}) };
  for (const k of ['mortas', 'bloqueadas', 'dexDiario']) delete out[k]; // 01/01 23:20 (celular esquentando): 1,8 MB que o painel baixava, abria e não usava. O robô tem tudo no estado completo
  // 19/12 (lista negra de devs): moeda esperando o creator não aparece no painel, nem nas compras das seguidas
  { const esp = state.esperaCreator || {}; out.seguirLog = (state.seguirLog || []).filter((x) => !esp[x.mint]); delete out.esperaCreator; }
  // estado completo: no disco do servidor, para o robô (gravado primeiro; se falhar, o painel continua com tudo)
  let completoOk = false;
  try { await mkdir(estadoDir, { recursive: true }); const tmp = fullPath + '.tmp'; await writeFile(tmp, JSON.stringify(encrypt(jup ? { ...state, jupKey: jup } : state, password, salt))); await rename(tmp, fullPath); completoOk = true; }
  catch (e) { console.error(`Não consegui gravar o estado completo no servidor (${e.message}); o painel recebe tudo nesta rodada`); }
  await writeFile(vaultPath, JSON.stringify(encrypt(completoOk ? out : (jup ? { ...state, jupKey: jup } : state), password, salt)));
  delete state.jupKey;
  await rm(plainPath, { force: true }); // não deixa versão aberta publicada
  console.log('Dados salvos criptografados (data.enc.json).');
} else {
  if (cfg.carteira?.enderecoPublico) console.error('AVISO: carteira conectada sem FARO_SENHA. Os dados ficam públicos.');
  await writeFile(plainPath, JSON.stringify(state));
}
console.log(`Pronto: ${JSON.stringify(state.lastRun.counts)}`);
// 06/12: exporta a simulação e as compras automáticas (só dados de moedas) para o ramo servidor-log (sim-dados.json)
try { const { exportarPerfil } = await import('./exporta-sim.mjs'); await exportarPerfil({ root, estadoDir }); } catch (e) { console.log(`Resumo do perfil: ${e.message}`); }
try { const { exportarSimDados } = await import('./exporta-sim.mjs'); await exportarSimDados(state, { root, estadoDir }); } catch (e) { console.log(`Exportar simulação: ${e.message}`); }
try { const { salvarSnapshotApi } = await import('./dados-ia.mjs'); await salvarSnapshotApi(state, { root }); } catch (e) { console.log(`API de leitura: ${e.message}`); }
try { const { rodarInvestigacoes } = await import('./distribuidora.mjs'); await rodarInvestigacoes(cfg, { estadoDir }); } catch (e) { console.log(`Distribuidora: ${e.message}`); }
try { const { exportarArquivoSim } = await import('./exporta-sim.mjs'); const { DIR_ARQUIVO } = await import('./sim-vida.mjs'); await exportarArquivoSim({ root, estadoDir, dirArquivo: DIR_ARQUIVO }); } catch (e) { console.log(`Arquivo da simulação: ${e.message}`); }
