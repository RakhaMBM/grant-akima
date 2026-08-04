# Деплой на Ubuntu / Debian

Инструкция для чистого сервера. Все команды — от пользователя с `sudo`.
Замените `example.com` на ваш домен, а `<...>` на свои значения.

## 1. Установить Node.js LTS и nginx

```bash
sudo apt update
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs nginx
node -v   # проверка
```

## 2. Создать системного пользователя и каталог

```bash
sudo useradd --system --create-home --home-dir /opt/grant-akima grant
sudo chown -R grant:grant /opt/grant-akima
```

## 3. Получить код

```bash
sudo -u grant git clone https://github.com/RakhaMBM/grant-akima.git /opt/grant-akima
cd /opt/grant-akima
sudo -u grant npm install --omit=dev
sudo -u grant npm install tailwindcss --no-save   # только для сборки стилей
sudo -u grant npm run build:css
```
> `tailwind.css` уже лежит в репозитории, поэтому шаг `build:css` нужен только
> если вы меняли стили. Можно пропустить.

## 4. Настроить .env

```bash
sudo -u grant cp .env.example .env
sudo -u grant nano .env
```
Заполнить:
- `NODE_ENV=production`
- `PORT=3000`
- `SESSION_SECRET=` — сгенерировать: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
- `DB_PATH=/opt/grant-akima/data/grants.db`
- `TRUST_PROXY=1`

## 5. Создать первого администратора

```bash
cd /opt/grant-akima
sudo -u grant node scripts/create-admin.js <логин> '<надёжный_пароль>' admin
```

## 6. Запустить как сервис (systemd)

```bash
sudo cp deploy/grant-akima.service /etc/systemd/system/grant-akima.service
sudo systemctl daemon-reload
sudo systemctl enable --now grant-akima
sudo systemctl status grant-akima      # должно быть active (running)
curl -s localhost:3000/api/health      # {"ok":true}
```

## 7. Настроить nginx + HTTPS

```bash
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/grant-akima
sudo nano /etc/nginx/sites-available/grant-akima   # вписать домен
sudo ln -s /etc/nginx/sites-available/grant-akima /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# TLS-сертификат Let's Encrypt
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d example.com -d www.example.com
```
Certbot сам добавит HTTPS и редирект. После этого `TRUST_PROXY=1` обеспечит
корректную работу secure-кук за прокси.

## 8. Файрвол (опционально, но желательно)

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
```

## Обновление версии

```bash
cd /opt/grant-akima
sudo -u grant cp -a data ~/grants-data-$(date +%F-%H%M)   # бэкап БД + документов
sudo -u grant git pull
sudo -u grant npm install --omit=dev
sudo -u grant npm run build:css   # если менялись стили
sudo systemctl restart grant-akima
```
Схема БД мигрирует автоматически при старте (добавляет недостающие колонки).

> Крупное обновление от 2026-08 (новая анкета, загрузка документов, справочники,
> новый лимит nginx `client_max_body_size 30m`, зависимость `multer`) выполняется по
> пошаговому ранбуку: **`deploy/UPDATE-anketa-2026-08.md`**. Обязательно подними лимит
> тела запроса в установленном конфиге nginx — иначе загрузка файлов вернёт 413.

## Бэкап базы и документов

Подтверждающие документы лежат в `data/uploads`, поэтому бэкапить нужно **всю папку
`data/`**, а не только файл БД:

```bash
sudo systemctl stop grant-akima
sudo -u grant cp -a /opt/grant-akima/data ~/grants-data-$(date +%F).bak
sudo systemctl start grant-akima
```
Для копии БД без остановки сервиса: `sqlite3 data/grants.db ".backup '/path/backup.db'"`
(документы из `data/uploads` копируйте отдельно, например `cp -a`).

## Логи

```bash
sudo journalctl -u grant-akima -f
```
