'use strict';

// Проверка, что пользователь вошёл как администратор.
function requireAuth(req, res, next) {
  if (req.session && req.session.adminId) return next();
  return res.status(401).json({ error: 'Требуется авторизация' });
}

// Проверка роли. Пример: requireRole('admin')
function requireRole(...roles) {
  return function (req, res, next) {
    if (req.session && req.session.adminId && roles.includes(req.session.adminRole)) {
      return next();
    }
    return res.status(403).json({ error: 'Недостаточно прав' });
  };
}

module.exports = { requireAuth, requireRole };
