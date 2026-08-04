'use strict';

const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { db, getSetting, setSetting } = require('../db');
const { rankApplications, totalConfiguredGrants } = require('../ranking');
const { requireAuth, requireRole } = require('../middleware/auth');
const { verifyCsrf } = require('../middleware/csrf');
const { uploadDir } = require('../middleware/uploads');
const {
  validateWeights,
  validateGrantCount,
  validateAdminInput,
  validateUniversities,
  validateSpecialties,
  validateSchools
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
    isRanked: getSetting('isRanked', false) === true,
    universities: getSetting('universities', []),
    specialties: getSetting('specialties', []),
    schools: getSetting('schools', [])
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

// ---------- Справочники: вузы, специальности, школы (полная замена списка) ----------

router.put('/universities', requireAuth, requireRole('admin'), verifyCsrf, (req, res) => {
  const vres = validateUniversities(req.body && req.body.universities);
  if (!vres.ok) return res.status(400).json({ error: vres.error });

  // Специальности не должны ссылаться на вуз, которого больше нет.
  const specialties = getSetting('specialties', []);
  const codes = new Set(vres.value.map((u) => u.code));
  for (const sp of specialties) {
    for (const u of sp.universities || []) {
      if (!codes.has(String(u.code))) {
        return res.status(400).json({
          error: 'Вуз ' + u.code + ' используется в специальности «' + sp.name + '». Сначала уберите его оттуда.'
        });
      }
    }
  }

  setSetting('universities', vres.value);
  res.json({ universities: vres.value });
});

router.put('/specialties', requireAuth, requireRole('admin'), verifyCsrf, (req, res) => {
  const universities = getSetting('universities', []);
  const vres = validateSpecialties(req.body && req.body.specialties, universities);
  if (!vres.ok) return res.status(400).json({ error: vres.error });
  setSetting('specialties', vres.value);
  res.json({ specialties: vres.value });
});

router.put('/schools', requireAuth, requireRole('admin'), verifyCsrf, (req, res) => {
  const vres = validateSchools(req.body && req.body.schools);
  if (!vres.ok) return res.status(400).json({ error: vres.error });
  setSetting('schools', vres.value);
  res.json({ schools: vres.value });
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

// Мапа id достижения -> имя поля-документа для скачивания.
const DOC_ROUTES = { ent: 'doc_ent', creative: 'doc_creative' };

router.get('/applications', requireAuth, (req, res) => {
  const weights = getSetting('weights', {});
  const specialties = getSetting('specialties', []);
  const universities = getSetting('universities', []);
  const uniName = new Map(universities.map((u) => [String(u.code), u.short || u.name]));
  const spName = new Map(specialties.map((s) => [String(s.code), s.name]));

  const rows = selectAll.all().map((row) => ({
    ...row,
    quotas: safeParse(row.quotas),
    achievements: safeParse(row.achievements)
  }));

  const { items } = rankApplications(rows, weights, specialties);
  const totalGrants = totalConfiguredGrants(specialties);

  const list = items.map((e) => {
    const row = e.row;
    const achDocs = safeParse(row.achievement_docs);
    // Список доступных для скачивания документов: [{ field, label }].
    const docs = [];
    if (row.doc_ent) docs.push({ field: 'ent', label: 'ЕНТ' });
    if (row.doc_creative) docs.push({ field: 'creative', label: 'Творческий' });
    for (const id of Object.keys(achDocs)) {
      if (achDocs[id]) docs.push({ field: 'ach_' + id, label: 'Достижение: ' + id });
    }

    return {
      id: row.id,
      createdAt: row.created_at,
      fullName: row.full_name,
      iin: row.iin,
      region: row.region,
      phone: row.phone,
      school: row.school,
      totalEnt: row.total_ent,
      entHistory: row.ent_history,
      entReadingLiteracy: row.ent_reading_literacy,
      entMathLiteracy: row.ent_math_literacy,
      subject1: row.subject1,
      subject2: row.subject2,
      subject1Score: row.subject1_score,
      subject2Score: row.subject2_score,
      studyForm: row.study_form,
      creativeExam: row.creative_exam,
      grade5Count: row.grade5_count,
      grade4Count: row.grade4_count,
      grade3Count: row.grade3_count,
      gpa: row.gpa,
      quotas: row.quotas,
      achievements: row.achievements,
      opGroup: row.op_group,
      specialtyName: spName.get(String(row.op_group)) || row.op_group,
      universityCode: row.university_code,
      universityName: uniName.get(String(row.university_code)) || row.university_code,
      docs,
      score: e.score,
      rank: e.rank,
      grantsInGroup: e.grantsInGroup,
      isWinner: e.isWinner
    };
  });

  res.json({ count: list.length, totalGrants, applicants: list });
});

// Скачивание подтверждающего документа заявки.
const selectAppDocs = db.prepare(
  'SELECT doc_ent, doc_creative, achievement_docs FROM applications WHERE id = ?'
);

router.get('/applications/:id/doc/:field', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Некорректный id' });

  const row = selectAppDocs.get(id);
  if (!row) return res.status(404).json({ error: 'Заявка не найдена' });

  const field = String(req.params.field);
  let filename = null;
  if (DOC_ROUTES[field]) {
    filename = row[DOC_ROUTES[field]];
  } else if (field.startsWith('ach_')) {
    const achId = field.slice(4);
    const docs = safeParse(row.achievement_docs);
    filename = docs[achId] || null;
  }

  // Защита от path traversal: принимаем только «плоское» имя файла.
  if (!filename || !/^[A-Za-z0-9._-]+$/.test(filename)) {
    return res.status(404).json({ error: 'Документ не найден' });
  }

  res.sendFile(path.join(uploadDir, filename), (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'Документ не найден' });
  });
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
