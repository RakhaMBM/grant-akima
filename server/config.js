'use strict';

require('dotenv').config();
const path = require('path');
const crypto = require('crypto');

const isProd = process.env.NODE_ENV === 'production';

let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  if (isProd) {
    // В production секрет обязателен — иначе сессии можно подделать.
    throw new Error('SESSION_SECRET обязателен в production. Сгенерируйте его и задайте в .env');
  }
  // Только для локальной разработки.
  sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn('[config] SESSION_SECRET не задан — используется временный (только для разработки).');
}

const dbPath = process.env.DB_PATH
  ? path.resolve(process.cwd(), process.env.DB_PATH)
  : path.join(__dirname, '..', 'data', 'grants.db');

// Папка для подтверждающих документов. По умолчанию рядом с БД, внутри data/
// (эта папка в .gitignore и не попадает в репозиторий).
const uploadDir = process.env.UPLOAD_DIR
  ? path.resolve(process.cwd(), process.env.UPLOAD_DIR)
  : path.join(path.dirname(dbPath), 'uploads');

module.exports = {
  isProd,
  port: parseInt(process.env.PORT || '3000', 10),
  sessionSecret,
  dbPath,
  uploadDir,
  trustProxy: process.env.TRUST_PROXY === '1'
};
