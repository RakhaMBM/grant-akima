# Обновление портала: новая анкета, загрузка документов, справочники (2026-08)

Ранбук для **Claude Code, работающего на сервере**. Обновляет уже развёрнутый портал
до версии с: контактным телефоном, выбором школы, баллами предметов ЕНТ и творческого
экзамена, **загрузкой подтверждающих документов (multer)**, справочниками
вузов/специальностей/школ и **групповым ранжированием по (специальность + вуз)**.

Выполняй шаги **строго по порядку**. После каждого шага есть проверка — если она не
проходит, **остановись** и не переходи дальше. В конце есть раздел «Откат».

---

## 0. Контекст и предположения

Значения по умолчанию (из `deploy/`). Если у тебя иначе — сначала уточни фактические:

```bash
APP_DIR=/opt/grant-akima          # каталог приложения
APP_USER=grant                    # системный пользователь сервиса
SERVICE=grant-akima               # имя systemd-сервиса
```

Проверь, что они верны (не додумывай — читай факты):

```bash
systemctl cat grant-akima | grep -E 'WorkingDirectory|User=|EnvironmentFile|ReadWritePaths'
```

Сверь `WorkingDirectory` → это `APP_DIR`, `User` → это `APP_USER`.
Дальше в командах подставляй реальные значения.

Что меняется этим обновлением и почему это важно:
- **Новая зависимость `multer`** — нужен `npm install`.
- **Схема БД дозаливается автоматически** при старте (ALTER TABLE add column). Миграция
  идемпотентна и безопасна, но **до неё делаем бэкап БД**.
- **Появляется папка загрузок** `data/uploads` (создаётся приложением сама, внутри `data/`,
  которая уже в `ReadWritePaths` systemd — доп. прав не требуется).
- **nginx**: лимит тела запроса поднят со `128k` до `30m`. `git pull` меняет только
  `deploy/nginx.conf.example` в репозитории, **но НЕ установленный конфиг** в
  `/etc/nginx/`. Его правим отдельно и **аккуратно** (там может быть HTTPS от certbot —
  переписывать файл целиком НЕЛЬЗЯ).

---

## 1. Бэкап перед обновлением (обязательно)

Останавливаем сервис для согласованной копии БД и всех загрузок, фиксируем текущий
коммит (понадобится для отката).

```bash
cd /opt/grant-akima
CUR_COMMIT=$(sudo -u grant git rev-parse HEAD); echo "Текущий коммит: $CUR_COMMIT"

sudo systemctl stop grant-akima

TS=$(date +%F-%H%M)
sudo -u grant mkdir -p /opt/grant-akima/backups
# БД целиком (включая WAL/SHM), чтобы копия была согласованной
sudo -u grant cp -a /opt/grant-akima/data "/opt/grant-akima/backups/data-$TS"
echo "Бэкап: /opt/grant-akima/backups/data-$TS   Коммит для отката: $CUR_COMMIT"
```

**Проверка:** каталог `backups/data-$TS` существует и содержит `grants.db`.
Запиши `$CUR_COMMIT` и путь бэкапа в вывод — они нужны при откате.

---

## 2. Обновить код

```bash
cd /opt/grant-akima
sudo -u grant git fetch --all
sudo -u grant git log --oneline -1 origin/main      # что прилетит
sudo -u grant git pull --ff-only
```

**Проверка:** появились новые файлы обновления:

```bash
ls -1 server/ranking.js server/middleware/uploads.js && echo "OK: новые модули на месте"
```

Если `git pull` не прошёл из-за локальных изменений — **не делай `reset --hard`**
вслепую. Покажи `git status`, разберись, при необходимости спроси у пользователя.

---

## 3. Установить зависимости (multer)

```bash
cd /opt/grant-akima
sudo -u grant npm install --omit=dev
```

**Проверка:**

```bash
sudo -u grant npm ls multer 2>/dev/null | grep multer && echo "OK: multer установлен"
```

Стили пересобирать не нужно (`public/assets/tailwind.css` уже в репозитории). `build:css`
запускай только если правил классы Tailwind.

---

## 4. Папка загрузок и права

Приложение создаёт `data/uploads` само при старте (под пользователем `grant`, внутри
`data/`, которая уже разрешена в `ReadWritePaths`). Отдельно создавать её не обязательно,
но убедимся во владельце всего каталога после `git pull` (часть файлов могла обновиться):

```bash
sudo chown -R grant:grant /opt/grant-akima
```

**Важно (условие):** только если ты в `.env` задаёшь `UPLOAD_DIR` **вне** `/opt/grant-akima/data`
(например, на другой диск) — этот путь нужно добавить в systemd, иначе запись упадёт из-за
`ProtectSystem=strict`:

```bash
# ТОЛЬКО если UPLOAD_DIR вне data/:
sudo systemctl edit grant-akima     # добавить: [Service]\nReadWritePaths=/ваш/путь
```
По умолчанию `UPLOAD_DIR` не задан → используется `data/uploads` → **ничего менять не надо**.

---

## 5. Запустить сервис (сработает миграция БД)

Миграция схемы выполняется автоматически при старте (добавляет колонки: `phone`,
`school`, баллы предметов ЕНТ, `creative_exam`, пути к документам и т.д.).

```bash
sudo systemctl start grant-akima
sleep 2
sudo systemctl is-active grant-akima && echo "OK: сервис активен"
```

**Проверка миграции** — новые колонки на месте и в логах нет ошибок:

```bash
# в логах не должно быть трейсбеков при старте
sudo journalctl -u grant-akima -n 40 --no-pager | grep -Ei 'error|SQLITE|throw' || echo "OK: ошибок при старте нет"

# health
curl -s localhost:3000/api/health && echo

# новые поля отдаются в публичном конфиге (вузы/специальности/школы)
curl -s localhost:3000/api/public/config \
  | grep -o '"universities"\|"specialties"\|"schools"\|"entSubjects"' | sort -u
```
Ожидается `{"ok":true}` и все четыре ключа (`universities`, `specialties`, `schools`,
`entSubjects`) в конфиге.

Если сервис **не поднялся** — смотри `journalctl -u grant-akima -n 60 --no-pager`,
не «чини» БД руками. При неустранимой ошибке миграции переходи к разделу «Откат».

---

## 6. Обновить nginx: лимит размера тела (client_max_body_size)

Анкета теперь несёт файлы (до 5 МБ на документ, несколько документов). Старый лимит
`128k` их обрежет (ошибка `413 Request Entity Too Large`). Правим **установленный**
конфиг **точечно**, НЕ перезаписывая файл целиком (в нём может быть HTTPS-секция от
certbot).

Найди установленный конфиг (обычно один из путей):

```bash
NGINX_CONF=$(ls /etc/nginx/sites-available/grant-akima 2>/dev/null || ls /etc/nginx/conf.d/grant-akima.conf 2>/dev/null)
echo "Конфиг nginx: $NGINX_CONF"
grep -n client_max_body_size "$NGINX_CONF" || echo "строки client_max_body_size нет"
```

Дальше — один из вариантов:

**(а) строка есть** — заменить значение на 30m (индентация и остальное сохранятся):

```bash
sudo sed -i -E 's/client_max_body_size[[:space:]]+[^;]+;/client_max_body_size 30m;/' "$NGINX_CONF"
```

**(б) строки нет** — добавить внутрь блока `server { ... }` (после `server_name`):

```bash
sudo sed -i -E '/server_name/a\    client_max_body_size 30m;' "$NGINX_CONF"
```

**Проверка и применение:**

```bash
grep client_max_body_size "$NGINX_CONF"     # должно быть 30m
sudo nginx -t && sudo systemctl reload nginx
```

> Не выполняй `cp deploy/nginx.conf.example` поверх установленного конфига на боевом
> сервере — это сотрёт добавленный certbot блок `listen 443` и HTTPS отвалится.

---

## 7. Финальная проверка (сквозная)

```bash
# 1) сервис и здоровье
sudo systemctl is-active grant-akima && curl -s localhost:3000/api/health && echo

# 2) через прокси отдаётся сайт
curl -sI https://ВАШ_ДОМЕН/ | head -1          # или http://IP/ если без TLS

# 3) справочники доступны публично
curl -s localhost:3000/api/public/config | grep -o '"schools"' && echo "OK: справочники есть"
```

Затем — ручная проверка в браузере (сообщи пользователю, пусть подтвердит):
- открыть форму «Подать заявку»: видны телефон, выбор школы, баллы предметов ЕНТ,
  поля творческого экзамена и загрузки документов, достижения (аттестат с отличием /
  алтын белгі / другое), выбор специальности → зависимый список вузов;
- войти в админку → вкладка **«Справочники»**: вузы, специальности с грантами по вузам,
  школы; во вкладке **«Кандидаты»** у поданных заявок есть ссылки на скачивание документов.

Существующие заявки, поданные до обновления, остаются валидными (новые поля получают
значения по умолчанию; у них не будет прикреплённых документов — это ожидаемо).

---

## Откат (если что-то пошло не так)

Возвращаем и код, и базу к состоянию до обновления.

```bash
sudo systemctl stop grant-akima
cd /opt/grant-akima

# 1) код назад на прежний коммит (подставь сохранённый $CUR_COMMIT из шага 1)
sudo -u grant git checkout <CUR_COMMIT>
sudo -u grant npm install --omit=dev

# 2) база назад из бэкапа (подставь путь из шага 1)
sudo rm -f data/grants.db data/grants.db-wal data/grants.db-shm
sudo -u grant cp -a /opt/grant-akima/backups/data-<TS>/. data/
sudo chown -R grant:grant /opt/grant-akima

# 3) при желании вернуть nginx-лимит (не обязательно, 30m совместим со старой версией)
#    sudo sed -i -E 's/client_max_body_size[[:space:]]+[^;]+;/client_max_body_size 128k;/' "$NGINX_CONF"
#    sudo nginx -t && sudo systemctl reload nginx

sudo systemctl start grant-akima
sudo systemctl is-active grant-akima && curl -s localhost:3000/api/health && echo
```

**Важно:** миграция только **добавляет** колонки и не удаляет данные, поэтому откат кода
без отката БД тоже работает (старый код просто игнорирует новые колонки). Восстановление
БД из бэкапа нужно лишь если повреждены сами данные.

---

## Краткая шпаргалка (для последующих обновлений)

Обычное обновление без смены схемы/зависимостей/nginx:

```bash
cd /opt/grant-akima
sudo -u grant cp -a data backups/data-$(date +%F-%H%M)   # бэкап
sudo -u grant git pull --ff-only
sudo -u grant npm install --omit=dev                      # если менялись зависимости
sudo systemctl restart grant-akima
sudo systemctl is-active grant-akima && curl -s localhost:3000/api/health
```
Не забывай про nginx `client_max_body_size` и про то, что бэкап документов — это копия
всей папки `data/` (в ней и БД, и `uploads/`).
