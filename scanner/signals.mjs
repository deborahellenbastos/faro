// Sinais de entrada e saída, a partir das velas de 5 min.
// A mesma lógica roda no robô (para avisar quando você não está olhando) e no painel (ao vivo).
// Ideia, tirada dos vídeos: não perseguir vela verde no topo; esperar a correção até a zona de
// 50% a 61,8% do último movimento; só entrar quando o fundo segurar e aparecer reação com compra;
// stop abaixo de 78,6% (se passar disso, a alta acabou); alvo no topo anterior; risco/retorno >= 2.

const pctTxt = (v) => `${Math.round(v)}%`;

// c = [[ms, open, high, low, close, volume], ...] do mais antigo para o mais novo
export function swingOf(c) {
  if (!Array.isArray(c) || c.length < 12) return null;
  let iHi = 0; c.forEach((x, i) => { if (x[2] >= c[iHi][2]) iHi = i; });
  let iLo = 0; for (let i = 0; i <= iHi; i++) if (c[i][3] <= c[iLo][3]) iLo = i;
  const hi = c[iHi][2], lo = c[iLo][3];
  if (!(lo > 0) || hi < lo * 1.3) return null;
  return { hi, lo, iHi, iLo, at: c[iHi][0] };
}

const fibPx = (s, r) => s.hi - (s.hi - s.lo) * r;

// ctx: { px (preço agora), buys5, sells5 (transações nos últimos 5 min), safety ('ok'|'info'|'warn'|'danger'), shape, rrMin }
export function entrySignal(c, ctx = {}) {
  const s = swingOf(c);
  if (!s && !(c?.length >= 12)) return { fase: 'sem-movimento', titulo: 'Moeda nova', msg: 'Com menos de 1 hora de gráfico, ainda não dá para medir a correção.', boa: false, nova: true }; // 01/01/2027 (Kerah, LM): subiu 16.000% e a tela dizia que não tinha subido 30%
  if (!s) return { fase: 'sem-movimento', titulo: 'Sem movimento para medir', msg: 'Ainda não houve uma alta de pelo menos 30% para medir a correção.', boa: false };
  const n = c.length;
  const px = ctx.px > 0 ? ctx.px : c[n - 1][4];
  const r = (s.hi - px) / (s.hi - s.lo);
  const z50 = fibPx(s, 0.5), z618 = fibPx(s, 0.618), z786 = fibPx(s, 0.786);
  const after = c.slice(s.iHi + 1);
  const low = Math.min(px, ...after.map((x) => x[3]));
  const stop = Math.min(z786, low) * 0.97;
  const alvo = s.hi;
  const rr = px > stop ? (alvo - px) / (px - stop) : 0;
  const rrMin = ctx.rrMin || 2;
  const base = { zona: [z618, z50], stop, alvo, rr, retr: r, key: `${s.at}` };
  if (ctx.safety === 'danger') return { ...base, fase: 'perigo', titulo: 'Não entrar', msg: 'A moeda está com sinal de perigo.', boa: false };
  if (ctx.shape === 'morta' || ctx.shape === 'reta') return { ...base, fase: 'evitar', titulo: 'Evitar', msg: ctx.shape === 'morta' ? 'Já passou do auge.' : 'Subida reta, sem correção: cara de rug.', boa: false };
  if (r > 0.786) return { ...base, fase: 'quebrou', titulo: 'Perdeu a estrutura', msg: `Devolveu ${pctTxt(r * 100)} da alta (passou de 78,6%). A alta acabou, evite.`, boa: false };
  if (r < 0.236 && s.iHi >= n - 3) return { ...base, fase: 'esticada', titulo: 'Esticada, no topo', msg: 'Comprar agora é perseguir preço. Espere corrigir até a zona de 50% a 61,8%.', boa: false };
  if (r < 0.382) return { ...base, fase: 'esperar', titulo: 'Esperar a correção', msg: `Corrigiu ${pctTxt(r * 100)} da alta. A zona de compra começa ${pctTxt((px / z50 - 1) * 100)} abaixo.`, boa: false };
  if (r < 0.5) return { ...base, fase: 'perto', titulo: 'Chegando na zona', msg: `Corrigiu ${pctTxt(r * 100)} da alta. Falta ${pctTxt((px / z50 - 1) * 100)} para a zona de 50% a 61,8%.`, boa: false };
  // Na zona (50% a 78,6%): precisa o fundo segurar e aparecer reação
  const deep = r > 0.65;
  const last = c[n - 1], prev = c[n - 2];
  // fundo segurou: a vela atual não fez mínima nova
  const held = after.length >= 3 && last[3] >= Math.min(...after.slice(0, -1).map((x) => x[3])) * 0.995;
  const green = px > last[1] && px > prev[4];
  const vols = after.slice(-7, -1).map((x) => x[5]).filter((v) => v > 0);
  const avgVol = vols.length ? vols.reduce((a, v) => a + v, 0) / vols.length : 0;
  const volOk = !avgVol || last[5] >= avgVol * 0.8 || prev[5] >= avgVol;
  const buyOk = ctx.buys5 == null || (ctx.buys5 + ctx.sells5 === 0) || ctx.buys5 >= ctx.sells5;
  const confirmed = held && green && (volOk || buyOk) && buyOk;
  // 19/11 (pedido da Kerah): o que faltou para virar "Boa entrada" (o robô anota no log e guarda para o relatório)
  const faltou = [];
  if (!held) faltou.push('fundo ainda caindo');
  if (!green) faltou.push('sem vela verde acima da anterior');
  if (!buyOk) faltou.push(`vendas dominando (${ctx.buys5} compras x ${ctx.sells5} vendas em 5 min)`);
  else if (!volOk) faltou.push('volume fraco');
  if (rr < rrMin) faltou.push(`alvo paga ${rr.toFixed(1)}x o risco (pede ${rrMin}x)`);
  if (ctx.safety === 'warn') faltou.push('alerta de atenção na moeda');
  const where = deep ? 'na parte funda da zona (61,8% a 78,6%)' : 'na zona de 50% a 61,8%';
  if (confirmed && rr >= rrMin && ctx.safety !== 'warn') {
    // Não repete o sinal numa moeda em que o último "Boa entrada" não andou (16/11: GOAT 4 sinais, ANGSTIPAN 3, nenhum passou de +11%)
    const bp = ctx.boaPrev, now = ctx.now || Date.now();
    const subiu = bp?.px > 0 ? (bp.max / bp.px - 1) * 100 : null;
    if (bp && subiu != null && now - bp.at >= 20 * 60000 && now - bp.at < (ctx.repetirHoras ?? 24) * 3600000 && subiu < (ctx.repetirSeSubiuPct ?? 10)) {
      const ha = now - bp.at < 3600000 ? `${Math.round((now - bp.at) / 60000)} min` : `${Math.round((now - bp.at) / 3600000)}h`;
      return { ...base, fase: 'repetido', titulo: 'Sinal repetido', msg: `O último "Boa entrada" desta moeda (há ${ha}) não andou: subiu no máximo ${Math.max(0, subiu).toFixed(0)}%. O Faro não repete o sinal.`, boa: false };
    }
    // Nota baixa demais para o sinal (16/11: GOAT deu "Boa entrada" com nota 38 e caiu 29%).
    // notaBaixa: o teste da nota da aprovação (só simulação) ainda pode usar esse sinal
    if (ctx.notaMin > 0 && ctx.score != null && ctx.score < ctx.notaMin) {
      return { ...base, fase: 'zona', titulo: 'Na zona, com reação', msg: `Reagiu ${where}, mas a nota da moeda está em ${Math.round(ctx.score)} (o sinal pede ${ctx.notaMin}+).`, boa: false, notaBaixa: true, faltou: [`nota ${Math.round(ctx.score)} (pede ${ctx.notaMin}+)`] };
    }
    return { ...base, fase: 'entrada', titulo: 'Boa entrada', msg: `Segurou ${where} e reagiu com compra. Stop abaixo do fundo, alvo no topo anterior.`, boa: true };
  }
  if (confirmed) return { ...base, faltou, fase: 'zona', titulo: 'Na zona, com reação', msg: ctx.safety === 'warn' ? 'Reagiu na zona, mas há um alerta de atenção na moeda.' : `Reagiu ${where}, mas o alvo paga menos de ${rrMin}x o risco.`, boa: false };
  return { ...base, faltou, fase: 'zona', titulo: 'Na zona de compra', msg: !held ? `Está ${where}, mas ainda fazendo fundos mais baixos. Espere segurar.` : `Está ${where}. Espere uma vela verde fechar acima da anterior, com compra.`, boa: false };
}

// Pico já passou (19/11, pedido da Kerah): nas 63 compras feitas depois do pico da moeda (15 a 19/11), só 8 deram
// lucro e elas somaram -0,57 SOL, quase todo o prejuízo da carteira. Trava a entrada se a moeda está abaixoPct ou mais
// abaixo do maior preço dela e esse pico foi há minutos ou mais. Volta a liberar quando ela sobe de novo para perto do topo
export function peakPassed(px, ath, now, o = {}) {
  if (!(px > 0) || !(ath?.px > 0) || !ath.at) return null;
  const abaixo = (1 - px / ath.px) * 100, ha = (now - ath.at) / 60000;
  if (abaixo < (o.abaixoPct ?? 30) || ha < (o.minutos ?? 30)) return null;
  const quando = ha >= 120 ? `${Math.round(ha / 60)}h` : `${Math.round(ha)} min`;
  return { abaixo, ha, msg: `O pico desta moeda foi há ${quando} e ela está ${abaixo.toFixed(0)}% abaixo dele. Nas compras depois do pico, só 13% deram lucro. O Faro só libera se ela voltar para menos de ${o.abaixoPct ?? 30}% do topo.` };
}

// Stop móvel: depois de subir ativarPct desde a compra, o stop sobe junto e nunca desce.
// Fica no último fundo da subida (ou a distanciaPct abaixo do topo, o que for mais alto),
// nunca colado demais no topo (memecoin oscila) e garantindo pelo menos minimoTravadoPct de lucro.
// pos: { entryPx, entryAt, peak? }; prev = stop da rodada anterior (só sobe)
export function trailStop(c, pos, o = {}, prev = 0) {
  if (!(pos?.entryPx > 0)) return null;
  const ativar = o.ativarPct ?? 30, dist = o.distanciaPct ?? 25, minLock = o.minimoTravadoPct ?? 5;
  const since = (c || []).filter((x) => x[0] >= pos.entryAt - 300000);
  // 19/11 (pedido da Kerah): pico pelo FECHAMENTO das velas (pico: 'fechamento'). O pavio de cima é só um instante
  // e colava o stop num preço que a moeda nunca sustentou
  const pc = o.pico === 'fechamento' ? 4 : 2;
  const peak = Math.max(pos.entryPx, pos.peak || 0, ...since.map((x) => x[pc]));
  const peakGain = (peak / pos.entryPx - 1) * 100;
  if (peakGain < ativar && !(prev > 0)) return { ativo: false, peak, ativarPx: pos.entryPx * (1 + ativar / 100), falta: ativar - peakGain };
  // Começo da alta (até seguirAPartirPct): o stop fica logo acima da entrada, só sai se devolver quase tudo.
  // Memecoin corrige 20-30% no meio da subida; seguir o topo cedo demais vende na correção normal.
  const seguir = o.seguirAPartirPct ?? 60;
  const floor = pos.entryPx * (1 + minLock / 100);
  let stop = floor;
  if (peakGain >= seguir) {
    let pivot = 0;
    for (let i = 2; i < since.length - 2; i++) {
      const l = since[i][3];
      if (l < since[i - 1][3] && l < since[i - 2][3] && l < since[i + 1][3] && l < since[i + 2][3]) pivot = l;
    }
    stop = Math.min(Math.max(o.semPivo ? 0 : pivot * 0.97, peak * (1 - dist / 100)), peak * 0.88);
  }
  stop = Math.max(stop, floor, prev || 0);
  return { ativo: true, stop, peak, travadoPct: (stop / pos.entryPx - 1) * 100 };
}

// Como está a alta de uma moeda que você tem: fundos subindo, compra x venda, distância do topo
export function trendHealth(c, pos, ctx = {}) {
  const since = (c || []).filter((x) => x[0] >= pos.entryAt - 300000);
  const px = ctx.px > 0 ? ctx.px : since.length ? since[since.length - 1][4] : 0;
  const lows = [];
  for (let i = 2; i < since.length - 2; i++) {
    const l = since[i][3];
    if (l < since[i - 1][3] && l < since[i - 2][3] && l < since[i + 1][3] && l < since[i + 2][3]) lows.push(l);
  }
  const last3 = lows.slice(-3);
  const rising = last3.length >= 2 && last3.every((l, i) => i === 0 || l > last3[i - 1]);
  const peak = Math.max(px, ...since.map((x) => x[2]));
  const fromTop = peak > 0 ? (1 - px / peak) * 100 : 0;
  const ratio = (b, s) => (b + s > 0 ? (b / (b + s)) * 100 : null);
  return { lows: last3, rising, fromTop, buy5: ratio(ctx.buys5 || 0, ctx.sells5 || 0), buy1h: ratio(ctx.buys1h || 0, ctx.sells1h || 0) };
}

// pos: { entryPx, entryAt (ms) }; ctx: { px, buys5, sells5, safety, trail }
export function exitSignal(c, pos, ctx = {}) {
  if (!Array.isArray(c) || c.length < 6 || !(pos?.entryPx > 0)) return null;
  const n = c.length;
  const px = ctx.px > 0 ? ctx.px : c[n - 1][4];
  const before = c.filter((x) => x[0] < pos.entryAt);
  const since = c.filter((x) => x[0] >= pos.entryAt - 5 * 60000);
  const sw = swingOf(before);
  const preLow = before.length ? Math.min(...before.slice(-6).map((x) => x[3])) : pos.entryPx * 0.8;
  let stop = sw ? Math.min(fibPx(sw, 0.786), preLow) * 0.97 : Math.min(preLow * 0.97, pos.entryPx * 0.8);
  stop = Math.max(stop, pos.entryPx * 0.65);
  const alvo = sw && sw.hi > pos.entryPx * 1.1 ? sw.hi : pos.entryPx * 2;
  const peak = Math.max(px, ...since.map((x) => x[2]));
  const gain = (px / pos.entryPx - 1) * 100, peakGain = (peak / pos.entryPx - 1) * 100;
  const base = { stop, alvo, gain, peakGain, key: `${pos.entryAt}` };
  if (ctx.safety === 'danger') return { ...base, fase: 'sair', titulo: 'Sair', msg: 'Apareceu sinal de perigo na moeda.', ruim: true };
  if (ctx.trail?.ativo) { base.stop = ctx.trail.stop; base.trail = ctx.trail; }
  if (ctx.trail?.ativo && px < ctx.trail.stop) return { ...base, fase: 'sair', titulo: 'Bateu o stop móvel', msg: `Caiu abaixo do stop móvel. Vendendo aí você garante +${Math.round(ctx.trail.travadoPct)}%.`, ruim: true };
  if (px < stop) return { ...base, fase: 'sair', titulo: 'Perdeu o fundo', msg: 'O preço passou do stop do plano (abaixo do fundo da correção). Pelo plano, é hora de sair.', ruim: true };
  if (px >= alvo * 0.97) return { ...base, fase: 'realizar', titulo: 'Chegou no alvo', msg: 'Bateu no topo anterior. Bom ponto para vender tudo ou parte e garantir o lucro.', bom: true };
  if (peakGain >= 30 && gain <= peakGain * 0.5) return { ...base, fase: 'proteger', titulo: 'Devolvendo o lucro', msg: `Chegou a +${pctTxt(peakGain)} e devolveu metade ou mais. Proteja o que sobrou.`, ruim: true };
  const last3 = c.slice(-3);
  const wicks = last3.filter((x) => (x[2] - Math.max(x[1], x[4])) > Math.abs(x[4] - x[1]) * 1.5).length;
  const sells = ctx.buys5 != null && ctx.sells5 > ctx.buys5 * 1.5;
  if (gain >= 40 && wicks >= 2 && sells) return { ...base, fase: 'exaustao', titulo: 'Sinais de exaustão', msg: 'Velas com pavio longo em cima e mais venda que compra. Considere realizar parte.', ruim: true };
  return { ...base, fase: 'segurar', titulo: 'Dentro do plano', msg: ctx.trail?.ativo ? `Nada a fazer. O stop móvel já garante +${Math.round(ctx.trail.travadoPct)}% e sobe junto se ela subir.` : 'Nada a fazer: o preço está entre o stop e o alvo.' };
}

// Sinais de que a alta está perdendo força (usados para realizar o lucro antes do +100%)
// m: { candles, entryAt, buys5, sells5, vol5, volH1, fromPeak }
export function weakSignals(m) {
  const out = [];
  const b = m.buys5 || 0, s = m.sells5 || 0;
  if (b + s >= 10 && s / (b + s) >= 0.55) out.push({ id: 'vendas', forte: true, msg: `vendas dominando (${Math.round((s / (b + s)) * 100)}% nos últimos 5 min)` });
  if (m.volH1 > 0 && m.vol5 != null && m.vol5 < (m.volH1 / 12) * 0.4) out.push({ id: 'volume', forte: true, msg: 'volume secando (5 min bem abaixo da média da hora)' });
  const h = trendHealth(m.candles || [], { entryAt: m.entryAt || 0 }, {});
  if (h.lows.length >= 2 && !h.rising) out.push({ id: 'fundo', forte: true, msg: 'fez um fundo mais baixo' });
  if (m.fromPeak >= 10) out.push({ id: 'recuo', forte: m.fromPeak >= 15, msg: `recuou ${Math.round(m.fromPeak)}% do topo` });
  return out;
}
// Realização em faixas: com +50% vende se 2 sinais de fraqueza; com +80%, basta 1 sinal forte; senão segura até o +100%
export function realizeCheck(gain, weak, o = {}) {
  const faixas = [...(o.faixas || [{ lucroPct: 50, sinais: 2 }, { lucroPct: 80, sinais: 1 }])].sort((a, b) => b.lucroPct - a.lucroPct);
  const f = faixas.find((x) => gain >= x.lucroPct);
  if (!f) return { sell: false, faixa: null };
  const count = f.sinais <= 1 ? weak.filter((w) => w.forte).length : weak.length;
  return { sell: count >= f.sinais, faixa: f, count };
}

// Rompimento (só simulação por enquanto): moeda forte que corrige pouco, faz uma pausa perto do topo
// e rompe a máxima com volume e compra (casos goldie e RESPECT em 16/11). Velas de 5 min.
// ctx: { px, buys5, sells5 }
export function breakoutSignal(c, ctx = {}) {
  if (!Array.isArray(c) || c.length < 8) return null;
  const n = c.length, last = c[n - 1];
  const px = ctx.px > 0 ? ctx.px : last[4];
  const prior = c.slice(Math.max(0, n - 8), n - 1);           // ~35 min antes da vela atual
  const H = Math.max(...prior.map((x) => x[2]));               // topo a romper
  const pause = c.slice(n - 4, n - 1);                         // as 3 velas antes da atual
  const pHi = Math.max(...pause.map((x) => x[2])), pLo = Math.min(...pause.map((x) => x[3]));
  if (pHi / pLo > 1.3 || pLo < H * 0.75) return null;          // pausa curta e perto do topo (recuo de até 25%)
  if (!(px > H * 1.01 && px <= H * 1.15)) return null;         // rompeu, mas sem já ter disparado demais
  if (!(last[4] >= last[1])) return null;                      // vela atual verde
  const vols = pause.map((x) => x[5]).filter((v) => v > 0);
  const avgV = vols.length ? vols.reduce((a, v) => a + v, 0) / vols.length : 0;
  if (avgV && !(last[5] >= avgV * 1.2)) return null;           // volume subindo no rompimento
  const b = ctx.buys5 || 0, s = ctx.sells5 || 0;
  if (b + s >= 10 && b / (b + s) < 0.6) return null;           // 60%+ de compras
  const stop = pLo * 0.97;
  if ((px - stop) / px > 0.25) return null;                    // stop longe demais: não vale
  const alvo = px + 2.5 * (px - stop);
  return { tipo: 'entrada', fase: 'rompimento', titulo: 'Rompimento', boa: true, msg: `Fez uma pausa perto do topo e rompeu a máxima com volume e compra.`, stop, alvo, rr: 2.5, key: `${c[n - 1][0]}` };
}

// ---------- Perfil agressivo ----------
// Entrada rasa: em tendência forte a moeda às vezes só corrige até perto da 38,2% e volta a subir (LEOSTAR 16/11).
// Vale se corrigiu de 30% a 50% da alta, a tendência está organizada com compra dominando e a vela reagiu com compra.
// Stop logo abaixo da 50%, alvo no topo anterior.
export function shallowEntry(c, ctx = {}) {
  const s = swingOf(c);
  if (!s) return null;
  if (ctx.safety && ctx.safety !== 'ok') return null;
  if (ctx.shape !== 'organica') return null;
  if (!(ctx.buyRatioH1 >= 55)) return null;
  const n = c.length;
  const px = ctx.px > 0 ? ctx.px : c[n - 1][4];
  const r = (s.hi - px) / (s.hi - s.lo);
  if (r < 0.3 || r >= 0.5) return null;
  const after = c.slice(s.iHi + 1);
  if (after.length < 3) return null;
  const last = c[n - 1], prev = c[n - 2];
  const held = last[3] >= Math.min(...after.slice(0, -1).map((x) => x[3])) * 0.995;
  const green = px > last[1] && px > prev[4];
  const buyOk = ctx.buys5 == null || (ctx.buys5 + ctx.sells5 === 0) || ctx.buys5 >= ctx.sells5;
  if (!(held && green && buyOk)) return null;
  const stop = Math.min(fibPx(s, 0.5), ...after.map((x) => x[3])) * 0.97;
  const alvo = s.hi;
  const rr = px > stop ? (alvo - px) / (px - stop) : 0;
  if (rr < (ctx.rrMin || 1.5)) return null;
  return { fase: 'entrada', titulo: 'Boa entrada (38,2%)', boa: true, raso: true, msg: 'Tendência forte: corrigiu só até perto da 38,2% e reagiu com compra. Stop abaixo da 50%, alvo no topo anterior.', zona: [fibPx(s, 0.5), fibPx(s, 0.382)], stop, alvo, rr, retr: r, key: `raso-${s.at}` };
}

// Rompimento de base: a moeda passa 1h ou mais presa numa faixa e fecha acima do teto com volume e compra (GTA 16/11).
// Velas de 5 min. Stop um pouco abaixo do teto rompido; alvo = altura da faixa projetada a partir do teto.
export function baseBreakout(c, ctx = {}) {
  if (!c || c.length < 14) return null;
  if (ctx.safety && ctx.safety !== 'ok') return null;
  const n = c.length, last = c[n - 1];
  const px = ctx.px > 0 ? ctx.px : last[4];
  const minBars = ctx.baseMinVelas || 12; // 12 velas de 5 min = 1 hora
  // maior base possível (até 6 h) que termine na vela anterior e seja uma faixa (teto/fundo até 1,4x)
  let best = null;
  for (let len = minBars; len <= Math.min(72, n - 1); len++) {
    const win = c.slice(n - 1 - len, n - 1);
    const H = Math.max(...win.map((x) => x[2])), L = Math.min(...win.map((x) => x[3]));
    if (H / L > 1.4) break;
    best = { H, L, win };
  }
  if (!best) return null;
  const { H, L, win } = best;
  if (!(px > H * 1.01 && px < H * 1.2 && px > last[1])) return null;
  const vols = win.map((x) => x[5]).filter((v) => v > 0);
  const avgV = vols.length ? vols.reduce((a, v) => a + v, 0) / vols.length : 0;
  if (avgV && !(last[5] >= avgV * 1.5)) return null;
  if (ctx.buys5 != null && ctx.buys5 + ctx.sells5 > 0 && ctx.buys5 / (ctx.buys5 + ctx.sells5) < 0.55) return null;
  const stop = H * 0.93;
  const risk = (px - stop) / px;
  if (risk > 0.2) return null;
  // alvo: a altura da faixa projetada a partir do teto, ou +50% (onde o robô já começa a realizar), o que for maior
  const alvo = Math.max(H + (H - L), px * 1.5);
  const rr = (alvo - px) / (px - stop);
  if (rr < (ctx.rrMin || 1.5)) return null;
  return { fase: 'rompimento-base', titulo: 'Rompimento de base', boa: true, base: true, msg: `Ficou ${Math.round(win.length * 5 / 60 * 10) / 10}h presa numa faixa e rompeu o teto com volume e compra. Stop logo abaixo do teto, alvo na altura da faixa (ou +50%).`, stop, alvo, rr, key: `base-${win[0][0]}` };
}

// Subida saudável (aula de análise técnica, 17/11): para moedas seguras que sobem sem corrigir até a zona de 50% a 61,8%
// (caso Acrux). Velas de 5 min. Regras da aula:
// - Dow: topos e fundos subindo; - médias: preço acima da MME 9 e 21, as duas subindo, 9 acima da 21;
// - volume confirma: velas de alta com mais volume que as de baixa; correção com pouco volume;
// - clímax (vela gigante com volume 3x a média) = não entra; - não persegue: no máximo 25% acima da MME 21.
// Entrada: a correção encosta na MME 9 e a vela seguinte retoma com compra. Stop abaixo do último fundo (ou da MME 21).
const emaOf = (arr, n) => { const k = 2 / (n + 1); let e = arr[0]; return arr.map((v, i) => (i ? (e = v * k + e * (1 - k)) : e)); };
export function trendEntry(c, ctx = {}) {
  if (!Array.isArray(c) || c.length < 24) return null;
  if (ctx.safety && ctx.safety !== 'ok') return null;
  if (ctx.score != null && ctx.score < (ctx.notaTendencia ?? 70)) return null;
  if (ctx.shape && ['morta', 'reta'].includes(ctx.shape)) return null;
  const n = c.length, closes = c.map((x) => x[4]);
  const e9 = emaOf(closes, 9), e21 = emaOf(closes, 21);
  const px = ctx.px > 0 ? ctx.px : closes[n - 1];
  if (!(px > e21[n - 1] && e9[n - 1] > e21[n - 1] && e21[n - 1] > e21[n - 7] && e9[n - 1] > e9[n - 4])) return null;
  const blk = [c.slice(n - 24, n - 16), c.slice(n - 16, n - 8), c.slice(n - 8)];
  const hs = blk.map((b) => Math.max(...b.map((x) => x[2]))), ls = blk.map((b) => Math.min(...b.map((x) => x[3])));
  if (!(hs[1] > hs[0] && ls[1] > ls[0] && ls[2] > ls[1] && hs[2] >= hs[1] * 0.97)) return null;
  const w = c.slice(n - 21), avgV = (a) => (a.length ? a.reduce((s, x) => s + (x[5] || 0), 0) / a.length : 0);
  const vAvg = avgV(w), up = w.filter((x) => x[4] >= x[1]), dn = w.filter((x) => x[4] < x[1]);
  if (vAvg > 0 && !(avgV(up) > avgV(dn) * 1.2)) return null;
  const last = c[n - 1], prev = c[n - 2];
  if (vAvg > 0 && Math.max(last[5] || 0, prev[5] || 0) > vAvg * 3 && Math.max(last[2] - last[3], prev[2] - prev[3]) / px > 0.15) return null;
  if (px > e21[n - 1] * 1.25) return null;
  const pull = c.slice(n - 4, n - 1);
  const touched = pull.some((x, i) => x[3] <= e9[n - 4 + i] * 1.01);
  const pullQuiet = !(vAvg > 0) || avgV(pull) <= vAvg * 1.1;
  const resume = px > last[1] && px > e9[n - 1] && (!(vAvg > 0) || (last[5] || 0) >= vAvg * 0.8);
  const buyOk = ctx.buys5 == null || ctx.buys5 + ctx.sells5 === 0 || ctx.buys5 >= ctx.sells5;
  if (!(touched && pullQuiet && resume && buyOk)) return null;
  const stop = Math.min(Math.min(...c.slice(n - 8).map((x) => x[3])), e21[n - 1]) * 0.97;
  if ((px - stop) / px > 0.18) return null;
  const top = Math.max(...c.slice(n - 24).map((x) => x[2]));
  const alvo = Math.max(top + (top - ls[0]) * 0.5, px * 1.4);
  const rr = px > stop ? (alvo - px) / (px - stop) : 0;
  if (rr < (ctx.rrMin || 1.5)) return null;
  return { fase: 'entrada', titulo: 'Boa entrada (subida saudável)', boa: true, tendencia: true, msg: 'Subida saudável: topos e fundos subindo, preço acima das médias de 9 e 21 e mais volume nas altas. Corrigiu até a média com pouco volume e retomou com compra. Stop abaixo do último fundo, alvo na continuação da alta.', stop, alvo, rr, key: `tend-${c[n - 8][0]}` };
}

// Compras falsas (caso Lucia, 17/11): muitas compras pequenas (robôs) e o preço caindo mesmo assim.
// Enquanto a contagem mostra quase só compra, poucas vendas grandes (dev ou insiders) estão derrubando o preço. O golpe veio segundos depois.
// per: { h1: { buys, sells, chg }, m5: { buys, sells, chg } }
export function fakeBuys(per = {}) {
  for (const [k, minTx, nome] of [['m5', 40, '5 min'], ['h1', 200, '1 hora']]) {
    const P = per[k] || {}, b = Number(P.buys) || 0, s = Number(P.sells) || 0, chg = Number(P.chg);
    if (b + s >= minTx && b / (b + s) >= 0.8 && chg <= -10)
      return { janela: k, msg: `${Math.round((b / (b + s)) * 100)}% das transações são compras e mesmo assim o preço caiu ${Math.abs(chg).toFixed(0)}% em ${nome}: cara de compras falsas de robô com venda grande por trás (padrão de golpe)` };
  }
  return null;
}
