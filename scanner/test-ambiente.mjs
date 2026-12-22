// Ambiente do teste (importado antes de tudo em test.mjs): pastas temporárias, lista de bloqueio vazia e sem internet.
// Sem isso o teste gravava em /var/lib/faro (no servidor, os arquivos de verdade do robô) e tentava banir na rede as
// moedas de listas/devs-bloqueados.json a cada rodada simulada (~8 s cada uma)
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'faro-teste-'));
process.env.FARO_PUSH_DIR = dir;
process.env.FARO_GT_DIR = dir;
process.env.FARO_ESTADO = dir;
process.env.FARO_BLOQUEIO_ARQ = path.join(dir, 'devs-bloqueados.json');
process.env.FARO_VENDER_ARQ = path.join(dir, 'vender-agora.json');
writeFileSync(process.env.FARO_BLOQUEIO_ARQ, '{}');
writeFileSync(process.env.FARO_VENDER_ARQ, '{}');
globalThis.fetch = async (url) => { throw new Error(`teste sem internet: ${String(url).slice(0, 80)}`); };
