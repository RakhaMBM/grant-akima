'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { db, getSetting } = require('../db');
const { QUOTAS, ACHIEVEMENTS } = require('../constants');
const { validateApplication } = require('../validation');
const { computeScore } = require('../scoring');
const { verifyCsrf } = require('../middleware/csrf');

const router = express.Router();

// Ограничение на подачу заявок: не более 10 с одного IP в час (анти-спам).
const submitLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Слишком много попыток подачи. Попробуйте позже.' }
});

// Конфигурация для фронтенда: списки квот/достижений и статус публикации.
// Веса намеренно НЕ отдаём публично, чтобы нельзя было «подгонять» анкету.
router.get('/config', (req, res) => {
  res.json({
    quotas: QUOTAS,
    achievements: ACHIEVEMENTS,
    resultsPublished: getSetting('isRanked', false) === true
  });
});

const insertApplication = db.prepare(`
  INSERT INTO applications (
    created_at, full_name, iin, region, total_ent, subject1, subject2,
    study_form, op_group, university_code, creative_exam1, creative_exam2,
    grade5_count, grade4_count, grade3_count, gpa, achievement_codes,
    quotas, achievements, ip
  ) VALUES (
    @created_at, @full_name, @iin, @region, @total_ent, @subject1, @subject2,
    @study_form, @op_group, @university_code, @creative_exam1, @creative_exam2,
    @grade5_count, @grade4_count, @grade3_count, @gpa, @achievement_codes,
    @quotas, @achievements, @ip
  )
`);

const findByIin = db.prepare('SELECT id FROM applications WHERE iin = ?');

// Подача заявки.
router.post('/applications', submitLimiter, verifyCsrf, (req, res) => {
  const result = validateApplication(req.body);
  if (!result.ok) {
    return res.status(400).json({ error: 'Проверьте правильность заполнения', errors: result.errors });
  }

  const v = result.value;

  if (findByIin.get(v.iin)) {
    return res.status(409).json({ error: 'Заявка с таким ИИН уже подана. Повторная подача невозможна.' });
  }

  try {
    insertApplication.run({
      created_at: new Date().toISOString(),
      full_name: v.full_name,
      iin: v.iin,
      region: v.region,
      total_ent: v.total_ent,
      subject1: v.subject1,
      subject2: v.subject2,
      study_form: v.study_form,
      op_group: v.op_group,
      university_code: v.university_code,
      creative_exam1: v.creative_exam1,
      creative_exam2: v.creative_exam2,
      grade5_count: v.grade5_count,
      grade4_count: v.grade4_count,
      grade3_count: v.grade3_count,
      gpa: v.gpa,
      achievement_codes: v.achievement_codes,
      quotas: JSON.stringify(v.quotas),
      achievements: JSON.stringify(v.achievements),
      ip: req.ip
    });
  } catch (e) {
    // Гонка: уникальный индекс по iin сработал между проверкой и вставкой.
    if (e && e.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'Заявка с таким ИИН уже подана.' });
    }
    throw e;
  }

  res.status(201).json({ ok: true });
});

function maskIin(iin) {
  const s = String(iin || '');
  if (s.length !== 12) return '••••••••••••';
  return s.slice(0, 6) + '••••••';
}

const selectAllForRanking = db.prepare('SELECT * FROM applications');

// Публичные результаты. Доступны только после публикации админом.
router.get('/results', (req, res) => {
  if (getSetting('isRanked', false) !== true) {
    return res.status(403).json({ published: false, error: 'Результаты ещё не опубликованы' });
  }

  const weights = getSetting('weights', {});
  const grantCount = Number(getSetting('grantCount', 0)) || 0;

  const rows = selectAllForRanking.all().map((row) => {
    const app = {
      ...row,
      quotas: safeParse(row.quotas),
      achievements: safeParse(row.achievements)
    };
    return {
      fullName: row.full_name,
      iinMasked: maskIin(row.iin),
      score: computeScore(app, weights)
    };
  });

  rows.sort((a, b) => b.score - a.score);

  const list = rows.map((r, i) => ({
    rank: i + 1,
    fullName: r.fullName,
    iinMasked: r.iinMasked,
    score: r.score,
    isWinner: i < grantCount
  }));

  res.json({ published: true, grantCount, applicants: list });
});

function safeParse(s) {
  try { return JSON.parse(s); } catch (e) { return {}; }
}

module.exports = router;
