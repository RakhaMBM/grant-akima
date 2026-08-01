#!/usr/bin/env bash
#
# Автоматический деплой портала грантов на чистый Ubuntu/Debian.
# Запускать от root. Можно задать параметры через переменные окружения:
#   ADMIN_USER  — логин первого администратора (обязательно для создания админа)
#   ADMIN_PASS  — пароль первого администратора (мин. 10 символов)
#   DOMAIN      — домен сайта (если есть; для HTTPS). Пусто = доступ по IP.
#
# Пример:
#   ADMIN_USER=admin ADMIN_PASS='Очень-Длинный-Пароль-123' DOMAIN=grants.example.kz bash setup.sh
#
set -euo pipefail

REPO="${REPO:-https://github.com/RakhaMBM/grant-akima.git}"
APP_DIR="${APP_DIR:-/opt/grant-akima}"
APP_USER="${APP_USER:-grant}"
NODE_MAJOR="${NODE_MAJOR:-22}"
ADMIN_USER="${ADMIN_USER:-}"
ADMIN_PASS="${ADMIN_PASS:-}"
DOMAIN="${DOMAIN:-}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Запустите скрипт от root (sudo)."; exit 1
fi

echo "==> 1/7 Установка системных пакетов"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates git nginx

echo "==> 2/7 Node.js"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 18 ]; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi
echo "    node $(node -v)"

echo "==> 3/7 Пользователь и код"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  # каталог должен быть пуст для clone
  if [ -n "$(ls -A "$APP_DIR" 2>/dev/null)" ]; then
    echo "Каталог $APP_DIR не пуст и не является git-репозиторием. Прерываю."; exit 1
  fi
  git clone "$REPO" "$APP_DIR"
fi
cd "$APP_DIR"

echo "==> 4/7 Зависимости"
npm install --omit=dev

echo "==> 5/7 Конфигурация (.env) и администратор"
if [ ! -f "$APP_DIR/.env" ]; then
  SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")
  cat > "$APP_DIR/.env" <<EOF
NODE_ENV=production
PORT=3000
SESSION_SECRET=$SECRET
DB_PATH=$APP_DIR/data/grants.db
TRUST_PROXY=1
EOF
  echo "    .env создан (SESSION_SECRET сгенерирован)"
else
  echo "    .env уже существует — оставляю как есть"
fi

mkdir -p "$APP_DIR/data"
if [ -n "$ADMIN_USER" ] && [ -n "$ADMIN_PASS" ]; then
  node scripts/create-admin.js "$ADMIN_USER" "$ADMIN_PASS" admin \
    || echo "    (администратор не создан — возможно, уже существует)"
else
  echo "    ADMIN_USER/ADMIN_PASS не заданы — создайте админа позже:"
  echo "    sudo -u $APP_USER node $APP_DIR/scripts/create-admin.js <логин> <пароль> admin"
fi

# Все файлы — владельцу приложения; .env закрываем.
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
chmod 600 "$APP_DIR/.env"

echo "==> 6/7 Сервис systemd"
cp deploy/grant-akima.service /etc/systemd/system/grant-akima.service
systemctl daemon-reload
systemctl enable --now grant-akima
sleep 2
systemctl is-active grant-akima >/dev/null && echo "    сервис активен" || { echo "Сервис не запустился:"; journalctl -u grant-akima -n 30 --no-pager; exit 1; }

echo "==> 7/7 nginx"
SERVER_NAME="${DOMAIN:-_}"
sed "s/^\s*server_name .*/    server_name ${SERVER_NAME};/" deploy/nginx.conf.example > /etc/nginx/sites-available/grant-akima
ln -sf /etc/nginx/sites-available/grant-akima /etc/nginx/sites-enabled/grant-akima
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

IP=$(curl -s ifconfig.me || echo "<IP-сервера>")
echo
echo "============================================================"
echo " Готово!"
echo " Проверка: $(curl -s localhost:3000/api/health || echo 'нет ответа')"
echo " Сайт: http://${DOMAIN:-$IP}/"
if [ -n "$DOMAIN" ]; then
  echo
  echo " Включить HTTPS (домен ${DOMAIN} должен указывать на ${IP}):"
  echo "   apt install -y certbot python3-certbot-nginx"
  echo "   certbot --nginx -d ${DOMAIN}"
fi
echo "============================================================"
