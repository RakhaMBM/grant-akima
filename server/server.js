'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

const config = require('./config');
const { db } = require('./db');
const { ensureCsrf } = require('./middleware/csrf');
const publicRoutes = require('./routes/public');
const adminRoutes = require('./routes/admin');

const SqliteStore = require('better-sqlite3-session-store')(session);

const app = express();
app.disable('x-powered-by');

// За nginx-прокси нужно доверять заголовкам X-Forwarded-* (для IP и secure-кук).
if (config.trustProxy) app.set('trust proxy', 1);

// ---------- Заголовки безопасности (строгий CSP без внешних источников) ----------
const cspDirectives = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  styleSrc: ["'self'"],
  imgSrc: ["'self'", 'data:'],
  fontSrc: ["'self'"],
  connectSrc: ["'self'"],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
  frameAncestors: ["'none'"]
};
if (config.isProd) cspDirectives.upgradeInsecureRequests = [];

app.use(helmet({
  contentSecurityPolicy: { useDefaults: false, directives: cspDirectives },
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'same-origin' }
}));

// ---------- Базовый разбор тела/кук ----------
app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());

// ---------- Сессии (хранилище в той же SQLite) ----------
app.use(session({
  store: new SqliteStore({
    client: db,
    expired: { clear: true, intervalMs: 15 * 60 * 1000 }
  }),
  name: 'sid',
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.isProd,
    maxAge: 8 * 60 * 60 * 1000 // 8 часов
  }
}));

// ---------- Общий лимит на API (анти-флуд) ----------
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Слишком много запросов. Попробуйте позже.' }
});

// CSRF-кука выставляется на всех /api-запросах; проверка — в мутирующих маршрутах.
app.use('/api', apiLimiter, ensureCsrf);
app.use('/api/public', publicRoutes);
app.use('/api/admin', adminRoutes);

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------- Статика фронтенда ----------
app.use(express.static(path.join(__dirname, '..', 'public'), {
  extensions: ['html'],
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  }
}));

// 404 для неизвестных API-маршрутов.
app.use('/api', (req, res) => res.status(404).json({ error: 'Не найдено' }));

// ---------- Обработчик ошибок ----------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Слишком большой запрос' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Некорректный JSON' });
  }
  console.error('[error]', err);
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

// Запускаем прослушивание только при прямом вызове (node server/server.js).
// При require из тестов приложение экспортируется без вызова listen —
// тест сам поднимает его на эфемерном порту.
if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`Портал грантов запущен на http://localhost:${config.port} (${config.isProd ? 'production' : 'development'})`);
  });
}

module.exports = app;
