'use strict';

const crypto = require('crypto');
const config = require('../config');

const COOKIE = 'csrfToken';

// Double-submit cookie: токен лежит в не-httpOnly куке, фронтенд читает его и
// присылает в заголовке X-CSRF-Token. Сервер сверяет куку и заголовок.
// В связке с SameSite=Strict это надёжно защищает от CSRF.

function ensureCsrf(req, res, next) {
  let token = req.cookies && req.cookies[COOKIE];
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    token = crypto.randomBytes(32).toString('hex');
    res.cookie(COOKIE, token, {
      httpOnly: false, // фронтенд должен иметь возможность прочитать
      sameSite: 'strict',
      secure: config.isProd,
      path: '/'
    });
  }
  req.csrfToken = token;
  next();
}

function verifyCsrf(req, res, next) {
  const cookie = req.cookies && req.cookies[COOKIE];
  const header = req.get('x-csrf-token');
  if (
    cookie &&
    header &&
    cookie.length === header.length &&
    crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(header))
  ) {
    return next();
  }
  return res.status(403).json({ error: 'Проверка CSRF не пройдена. Обновите страницу.' });
}

module.exports = { ensureCsrf, verifyCsrf };
