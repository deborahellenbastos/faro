// 30/12: encerra o painel (infra/painel.mjs) que subiu antes do código novo; o systemd liga de novo em 5 s. Só processo do mesmo usuário e desta pasta
import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import path from 'node:path';
export function religarPainel(root, log = () => {}, { proc = '/proc', matar = (p) => process.kill(p, 'SIGTERM') } = {}) {
  const arq = path.join(root, 'infra', 'painel.mjs'), novo = Math.max(...[arq, path.join(root, 'scanner', 'reserva.mjs')].map((f) => statSync(f).mtimeMs)); let n = 0;
  for (const p of readdirSync(proc).filter((x) => /^\d+$/.test(x))) {
    try {
      const args = readFileSync(`${proc}/${p}/cmdline`, 'utf8').split('\0').filter(Boolean); if (args.length !== 2 || !/node$/.test(args[0])) continue;
      if (path.resolve(readlinkSync(`${proc}/${p}/cwd`), args[1]) !== arq || statSync(`${proc}/${p}`).ctimeMs >= novo) continue;
      matar(Number(p)); n++; log(`Painel: código novo, reiniciando (pid ${p})`);
    } catch { /* processo de outro usuário ou que já saiu */ }
  }
  return n;
}
