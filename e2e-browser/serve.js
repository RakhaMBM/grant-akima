'use strict';

/**
 * Запуск приложения для БРАУЗЕРНЫХ E2E-тестов (Playwright).
 *
 * Поднимает реальный сервер на выделенном порту против ОТДЕЛЬНОЙ временной БД,
 * заранее засевая одного администратора. Рабочую data/grants.db не трогает.
 * Вызывается из playwright.config.js как webServer.command.
 */

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const PORT = process.env.E2E_PORT || 3100;
const DB_PATH = path.join(os.tmpdir(), `grant-e2e-ui-${process.pid}.db`);

// Чистая БД на каждый прогон.
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(DB_PATH + suffix); } catch { /* нет файла — ок */ }
}

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'e2e-ui-secret-'.padEnd(64, 'x');
process.env.DB_PATH = DB_PATH;
process.env.PORT = String(PORT);

const { db } = require('../server/db');
const bcrypt = require('bcryptjs');

// Сеем администратора (логин/пароль совпадают с константами в тесте).
const exists = db.prepare('SELECT id FROM admins WHERE username = ?').get('root');
if (!exists) {
  db.prepare('INSERT INTO admins (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)')
    .run('root', bcrypt.hashSync('StrongPass123', 12), 'admin', new Date().toISOString());
}

// server.js слушает только при прямом запуске, поэтому поднимаем явно.
const app = require('../server/server');
app.listen(PORT, () => {
  console.log(`[e2e] портал поднят на http://localhost:${PORT} (БД: ${DB_PATH})`);
});
