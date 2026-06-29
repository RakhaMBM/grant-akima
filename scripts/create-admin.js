'use strict';

// Создание администратора из командной строки.
// Использование:
//   node scripts/create-admin.js <логин> <пароль> [роль]
//   npm run create-admin -- <логин> <пароль> [роль]
// Роль: admin (по умолчанию) | viewer

const bcrypt = require('bcryptjs');
const { db } = require('../server/db');
const { validateAdminInput } = require('../server/validation');

const [, , username, password, role = 'admin'] = process.argv;

if (!username || !password) {
  console.error('Использование: node scripts/create-admin.js <логин> <пароль> [admin|viewer]');
  process.exit(1);
}

const v = validateAdminInput({ username, password, role });
if (!v.ok) {
  console.error('Ошибка валидации:');
  for (const [k, msg] of Object.entries(v.errors)) console.error(`  - ${k}: ${msg}`);
  process.exit(1);
}

const exists = db.prepare('SELECT id FROM admins WHERE username = ?').get(v.value.username);
if (exists) {
  console.error(`Администратор «${v.value.username}» уже существует.`);
  process.exit(1);
}

const hash = bcrypt.hashSync(v.value.password, 12);
db.prepare('INSERT INTO admins (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)')
  .run(v.value.username, hash, v.value.role, new Date().toISOString());

console.log(`Администратор «${v.value.username}» (роль: ${v.value.role}) успешно создан.`);
process.exit(0);
