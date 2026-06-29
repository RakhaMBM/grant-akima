'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { db, getSetting, setSetting } = require('../db');
const { computeScore } = require('../scoring');
const { requireAuth, requireRole } = require('../middleware/auth');
const { verifyCsrf } = require('../middleware/csrf');
const {
  validateWeights,
  validateGrantCount,
  validateAdminInput
} = require('../validation');

const router = express.Router();

// Жёсткий лимит на попытки входа — защита от подбора пароля.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Слишком много попыток входа. Подождите 15 минут.' }
});

const findAdminByUsername = db.prepare('SELECT * FROM admins WHERE username = ?');
const findAdminById = db.prepare('SELECT id, username, role, created_at FROM admins WHERE id = ?');

// ---------- Аутентификация ----------

router.post('/login', loginLimiter, verifyCsrf, (req, res) => {
  const username = String((req.body && req.body.username) || '').trim().toLowerCase();
  const password = String((req.body && req.body.password) || '');

  const admin = username ? findAdminByUsername.get(username) : null;

  // Считаем хэш всегда (даже если юзера нет) — против тайминг-атаки на перечисление логинов.
  const dummyHash = '$2a$12$0000000000000000000000000000000000000000000000000000a';
  const ok = bcrypt.compareSync(password, admin ? admin.password_hash : dummyHash);

  if (!admin || !ok) {
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  }

  // Регенерация сессии против session fixation.
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'Ошибка сервера' });
    req.session.adminId = admin.id;
    req.session.adminRole = admin.role;
    req.session.adminUsername = admin.username;
    req.session.save((err2) => {
      if (err2) return res.status(500).json({ error: 'Ошибка сервера' });
      res.json({ id: admin.id, username: admin.username, role: admin.role });
    });
  });
});

router.post('/logout', verifyCsrf, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('sid');
    res.json({ ok: true });
  });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({
    id: req.session.adminId,
    username: req.session.adminUsername,
    role: req.session.adminRole
  });
});

// ---------- Настройки отбора ----------

router.get('/settings', requireAuth, (req, res) => {
  res.json({
    weights: getSetting('weights', {}),
    grantCount: getSetting('grantCount', 0),
    isRanked: getSetting('isRanked', false) === true
  });
});

router.put('/settings', requireAuth, requireRole('admin'), verifyCsrf, (req, res) => {
  const body = req.body || {};
  const wres = validateWeights(body.weights);
  if (!wres.ok) {
    return res.status(400).json({ error: 'Некорректные веса', errors: wres.errors });
  }
  if (!validateGrantCount(body.grantCount)) {
    return res.status(400).json({ error: 'Количество грантов: целое число 0–1000000' });
  }

  setSetting('weights', wres.value);
  setSetting('grantCount', Number(body.grantCount));

  res.json({
    weights: getSetting('weights', {}),
    grantCount: getSetting('grantCount', 0),
    isRanked: getSetting('isRanked', false) === true
  });
});

router.post('/publish', requireAuth, requireRole('admin'), verifyCsrf, (req, res) => {
  setSetting('isRanked', true);
  res.json({ isRanked: true });
});

router.post('/unpublish', requireAuth, requireRole('admin'), verifyCsrf, (req, res) => {
  setSetting('isRanked', false);
  res.json({ isRanked: false });
});

// ---------- Кандидаты ----------

const selectAll = db.prepare('SELECT * FROM applications');

router.get('/applications', requireAuth, (req, res) => {
  const weights = getSetting('weights', {});
  const grantCount = Number(getSetting('grantCount', 0)) || 0;

  const rows = selectAll.all().map((row) => {
    const app = {
      ...row,
      quotas: safeParse(row.quotas),
      achievements: safeParse(row.achievements)
    };
    return {
      id: row.id,
      createdAt: row.created_at,
      fullName: row.full_name,
      iin: row.iin,
      region: row.region,
      totalEnt: row.total_ent,
      opGroup: row.op_group,
      universityCode: row.university_code,
      score: computeScore(app, weights)
    };
  });

  rows.sort((a, b) => b.score - a.score);
  const list = rows.map((r, i) => ({ ...r, rank: i + 1, isWinner: i < grantCount }));

  res.json({ count: list.length, grantCount, applicants: list });
});

// ---------- Управление администраторами (только роль admin) ----------

const listAdmins = db.prepare('SELECT id, username, role, created_at FROM admins ORDER BY id');
const insertAdmin = db.prepare(
  'INSERT INTO admins (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)'
);
const deleteAdmin = db.prepare('DELETE FROM admins WHERE id = ?');
const countAdmins = db.prepare("SELECT COUNT(*) AS c FROM admins WHERE role = 'admin'");

router.get('/admins', requireAuth, requireRole('admin'), (req, res) => {
  res.json({ admins: listAdmins.all() });
});

router.post('/admins', requireAuth, requireRole('admin'), verifyCsrf, (req, res) => {
  const vres = validateAdminInput(req.body);
  if (!vres.ok) {
    return res.status(400).json({ error: 'Проверьте данные', errors: vres.errors });
  }
  if (findAdminByUsername.get(vres.value.username)) {
    return res.status(409).json({ error: 'Администратор с таким логином уже существует' });
  }

  const hash = bcrypt.hashSync(vres.value.password, 12);
  const info = insertAdmin.run(vres.value.username, hash, vres.value.role, new Date().toISOString());
  res.status(201).json(findAdminById.get(info.lastInsertRowid));
});

router.delete('/admins/:id', requireAuth, requireRole('admin'), verifyCsrf, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Некорректный id' });

  if (id === req.session.adminId) {
    return res.status(400).json({ error: 'Нельзя удалить собственную учётную запись' });
  }

  const target = findAdminById.get(id);
  if (!target) return res.status(404).json({ error: 'Администратор не найден' });

  // Нельзя удалить последнего администратора с полными правами.
  if (target.role === 'admin' && countAdmins.get().c <= 1) {
    return res.status(400).json({ error: 'Нельзя удалить последнего администратора' });
  }

  deleteAdmin.run(id);
  res.json({ ok: true });
});

function safeParse(s) {
  try { return JSON.parse(s); } catch (e) { return {}; }
}

module.exports = router;
