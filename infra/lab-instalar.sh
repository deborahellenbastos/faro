#!/usr/bin/env bash
# 08/12 (pedido da Kerah): instala o FARO LABORATÓRIO no mesmo servidor do Faro, sem mexer no Faro principal.
# O laboratório roda o repositório deborahellenbastos/faro-lab (onde a Muse pode mexer), com:
#   - carteira PRÓPRIA, criada aqui no servidor (a chave privada nunca sai daqui)
#   - pasta de dados própria (/var/lib/faro-lab), log próprio (/var/log/faro-lab)
#   - painel próprio em 127.0.0.1:8081 (o Cloudflare leva para lab.meufaro.tech)
#   - mesma chave da Jupiter, mesmo RPC e mesma senha do painel do Faro principal (copiadas do /etc/faro/faro.env)
# O Faro principal (/opt/faro/repo, serviços faro e faro-painel, carteira atual) não é tocado.
# Rode como root, uma vez:
#   curl -fsSL https://raw.githubusercontent.com/deborahellenbastos/faro/main/infra/lab-instalar.sh -o lab.sh && bash lab.sh
# Pode rodar de novo: completa o que faltar e não troca a carteira já criada.
set -euo pipefail
REPO="deborahellenbastos/faro-lab"
DIR=/opt/faro-lab/repo
DADOS=/var/lib/faro-lab
LOGS=/var/log/faro-lab
ENVF=/etc/faro/faro-lab.env
ENV_PRINCIPAL=/etc/faro/faro.env
PORTA=8081
TTY=/dev/tty
pergunta() { local v; read -r -p "$1" v < "$TTY"; echo "$v"; }
passo() { echo; echo "==> $*"; }
[ "$(id -u)" = 0 ] || { echo "Rode como root."; exit 1; }
[ -f "$ENV_PRINCIPAL" ] || { echo "Não achei $ENV_PRINCIPAL (o Faro principal precisa estar instalado)."; exit 1; }
id faro >/dev/null 2>&1 || { echo "Não achei o usuário faro (o Faro principal precisa estar instalado)."; exit 1; }

passo "1/6 Pastas do laboratório"
mkdir -p /opt/faro-lab "$DADOS" "$LOGS"
chown -R faro:faro /opt/faro-lab "$DADOS" "$LOGS"

passo "2/6 Chave de acesso ao GitHub só do faro-lab"
# O GitHub não deixa a mesma chave em dois repositórios, então o laboratório tem a sua (id_faro_lab)
if [ ! -f /home/faro/.ssh/id_faro_lab ]; then
  sudo -u faro ssh-keygen -q -t ed25519 -N '' -C "robo-faro-lab" -f /home/faro/.ssh/id_faro_lab
fi
if ! grep -q "Host github-lab" /home/faro/.ssh/config 2>/dev/null; then
  printf '\nHost github-lab\n  HostName github.com\n  User git\n  IdentityFile ~/.ssh/id_faro_lab\n  IdentitiesOnly yes\n' >> /home/faro/.ssh/config
  chown faro:faro /home/faro/.ssh/config; chmod 600 /home/faro/.ssh/config
fi
lab_ok() { local r; r=$(sudo -u faro ssh -o BatchMode=yes -o ConnectTimeout=15 -T github-lab 2>&1 || true); [[ "$r" == *"successfully authenticated"* ]] && sudo -u faro git ls-remote -q "git@github-lab:$REPO.git" >/dev/null 2>&1; }
until lab_ok; do
  echo
  echo "Adicione esta chave no GitHub (é pública, pode copiar à vontade):"
  echo "  github.com/$REPO -> Settings -> Deploy keys -> Add deploy key"
  echo "  Title: servidor-lab   -   marque \"Allow write access\""
  echo
  cat /home/faro/.ssh/id_faro_lab.pub
  echo
  pergunta "Depois de salvar no GitHub, aperte Enter para testar... " >/dev/null
done
echo "Acesso ao faro-lab ok."

passo "3/6 Baixando o faro-lab"
if [ ! -d "$DIR/.git" ]; then
  sudo -u faro git clone -q "git@github-lab:$REPO.git" "$DIR"
else
  sudo -u faro git -C "$DIR" fetch -q origin main && sudo -u faro git -C "$DIR" reset -q --hard origin/main
fi
sudo -u faro sh -c "cd $DIR && npm install --no-save --no-audit --no-fund @solana/web3.js@1 bs58@6 web-push@3 >/dev/null"

passo "4/6 Carteira própria do laboratório"
if [ ! -f "$ENVF" ]; then
  # Cria a carteira aqui mesmo. A chave privada vai direto para o arquivo de segredos e não aparece na tela
  CARTEIRA=$(cd "$DIR" && sudo -u faro node -e '
    const { Keypair } = require("@solana/web3.js"); const bs58 = require("bs58").default || require("bs58");
    const k = Keypair.generate(); process.stdout.write(k.publicKey.toBase58() + " " + bs58.encode(k.secretKey));')
  PUB="${CARTEIRA%% *}"; PRIV="${CARTEIRA#* }"; unset CARTEIRA
  # Copia do Faro principal só o que é comum: senha do painel, chave da Jupiter e RPC
  pega() { grep -E "^$1=" "$ENV_PRINCIPAL" | head -1 | cut -d= -f2- || true; }
  umask 077
  cat > "$ENVF" <<ENV
FARO_SENHA=$(pega FARO_SENHA)
JUPITER_API_KEY=$(pega JUPITER_API_KEY)
SOLANA_RPC_URL=$(pega SOLANA_RPC_URL)
FARO_WALLET='$PUB'
SOLANA_PRIVATE_KEY='$PRIV'
AUTO_BUY=true
AUTO_SELL=true
LUCRO_AUTO=true
VIGIA=true
BRANCH=main
FARO_INTERVALO=120
FARO_PUSH_DIR=$DADOS
FARO_ESTADO=$DADOS
FARO_LAB=1
ENV
  unset PRIV
  chown root:faro "$ENVF"; chmod 640 "$ENVF"
  echo "Carteira do laboratório criada: $PUB"
else
  PUB=$(grep -E "^FARO_WALLET=" "$ENVF" | cut -d= -f2- | tr -d "'")
  echo "Carteira do laboratório (já existia): $PUB"
fi

passo "5/6 Ligando o robô e o painel do laboratório"
cat > /etc/systemd/system/faro-lab.service <<UNIT
[Unit]
Description=Robo Faro LABORATORIO (faro-lab)
After=network-online.target
Wants=network-online.target

[Service]
User=faro
WorkingDirectory=$DIR
EnvironmentFile=$ENVF
ExecStart=/bin/bash $DIR/infra/rodar.sh
Restart=always
RestartSec=10
StandardOutput=append:$LOGS/robo.log
StandardError=append:$LOGS/robo.log
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/faro-lab-painel.service <<UNIT
[Unit]
Description=Painel do Faro LABORATORIO (so local, para o tunel do Cloudflare)
After=network-online.target
Wants=network-online.target

[Service]
User=faro
WorkingDirectory=$DIR
Environment=FARO_PUSH_DIR=$DADOS
Environment=FARO_PAINEL_PORTA=$PORTA
Environment=FARO_PAINEL_ORIGEM=https://lab.meufaro.tech
ExecStart=/usr/bin/node $DIR/infra/painel.mjs
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/logrotate.d/faro-lab <<ROT
$LOGS/*.log {
  daily
  rotate 7
  compress
  missingok
  notifempty
  copytruncate
}
ROT
systemctl daemon-reload
systemctl enable faro-lab faro-lab-painel >/dev/null 2>&1
systemctl restart faro-lab faro-lab-painel
sleep 5

passo "6/6 Conferindo"
ok=1
systemctl is-active --quiet faro && echo "OK    Faro principal continua rodando" || { echo "ATENÇÃO  o Faro principal não está ativo"; ok=0; }
systemctl is-active --quiet faro-lab && echo "OK    Robô do laboratório rodando" || { echo "ERRO  robô do laboratório parado: journalctl -u faro-lab -n 30"; ok=0; }
if systemctl is-active --quiet faro-lab-painel && curl -fsS -o /dev/null "http://127.0.0.1:$PORTA/"; then echo "OK    Painel do laboratório em http://127.0.0.1:$PORTA"; else echo "ERRO  painel do laboratório: journalctl -u faro-lab-painel -n 30"; ok=0; fi
echo
echo "Carteira do laboratório (mande SOL para ela pela Phantom):"
echo "  $PUB"
echo
echo "Para ver a chave privada (só se quiser importar na Phantom):  grep SOLANA_PRIVATE_KEY $ENVF"
[ "$ok" = 1 ] && echo "Pronto." || echo "Terminou com avisos (veja acima)."
