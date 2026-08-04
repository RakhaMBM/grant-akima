'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { db, getSetting } = require('../db');
const {
  QUOTAS,
  ACHIEVEMENTS,
  ENT_SUBJECTS,
  QUOTA_IDS,
  ACHIEVEMENT_IDS
} = require('../constants');
const { validateApplication, validateSpecialtyUniversity } = require('../validation');
const { rankApplications, totalConfiguredGrants } = require('../ranking');
const { verifyCsrf } = require('../middleware/csrf');
const { handleUpload, removeUploaded } = require('../middleware/uploads');

const router = express.Router();

// Ограничение на подачу заявок: не более 10 с одного IP в час (анти-спам).
const submitLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Слишком много попыток подачи. Попробуйте позже.' }
});

// Конфигурация для фронтенда: справочники и статус публикации.
// Веса намеренно НЕ отдаём публично, чтобы нельзя было «подгонять» анкету.
router.get('/config', (req, res) => {
  res.json({
    quotas: QUOTAS,
    achievements: ACHIEVEMENTS,
    entSubjects: ENT_SUBJECTS,
    universities: getSetting('universities', []),
    specialties: getSetting('specialties', []),
    schools: getSetting('schools', []),
    resultsPublished: getSetting('isRanked', false) === true
  });
});

const insertApplication = db.prepare(`
  INSERT INTO applications (
    created_at, full_name, iin, region, phone, school, total_ent,
    ent_history, ent_reading_literacy, ent_math_literacy,
    subject1, subject2, subject1_score, subject2_score,
    study_form, op_group, university_code, creative_exam,
    grade5_count, grade4_count, grade3_count, gpa, achievement_codes,
    quotas, achievements, doc_ent, doc_creative, achievement_docs, ip
  ) VALUES (
    @created_at, @full_name, @iin, @region, @phone, @school, @total_ent,
    @ent_history, @ent_reading_literacy, @ent_math_literacy,
    @subject1, @subject2, @subject1_score, @subject2_score,
    @study_form, @op_group, @university_code, @creative_exam,
    @grade5_count, @grade4_count, @grade3_count, @gpa, @achievement_codes,
    @quotas, @achievements, @doc_ent, @doc_creative, @achievement_docs, @ip
  )
`);

const findByIin = db.prepare('SELECT id FROM applications WHERE iin = ?');

// Достаёт имя файла из результата multer для заданного поля (или null).
function fileName(files, field) {
  return files && files[field] && files[field][0] ? files[field][0].filename : null;
}

// Подача заявки (multipart/form-data — вместе с подтверждающими документами).
router.post('/applications', submitLimiter, verifyCsrf, handleUpload, (req, res) => {
  const files = req.files || {};

  // Собираем тело: плоские поля quota_* / ach_* превращаем в объекты-флаги.
  const body = Object.assign({}, req.body);
  const isTrue = (v) => v === 'true' || v === 'on' || v === '1' || v === true;
  body.quotas = {};
  for (const id of QUOTA_IDS) body.quotas[id] = isTrue(req.body['quota_' + id]);
  body.achievements = {};
  for (const id of ACHIEVEMENT_IDS) body.achievements[id] = isTrue(req.body['ach_' + id]);

  const result = validateApplication(body);
  const errors = result.ok ? {} : Object.assign({}, result.errors);

  // Проверка справочника: специальность и вуз должны существовать и быть связаны.
  const specialties = getSetting('specialties', []);
  if (result.ok) {
    Object.assign(errors, validateSpecialtyUniversity(result.value.op_group, result.value.university_code, specialties));
  }

  // Обязательность документов: ЕНТ — всегда; творческий — если указан балл;
  // достижение — если отмечено.
  if (result.ok) {
    if (!fileName(files, 'docEnt')) errors.docEnt = 'Приложите документ с баллами ЕНТ';
    if (result.value.creative_exam > 0 && !fileName(files, 'docCreative')) {
      errors.docCreative = 'Приложите документ с баллом творческого экзамена';
    }
    for (const id of ACHIEVEMENT_IDS) {
      if (result.value.achievements[id] && !fileName(files, 'docAch_' + id)) {
        errors['docAch_' + id] = 'Приложите подтверждающий документ';
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    removeUploaded(files);
    return res.status(400).json({ error: 'Проверьте правильность заполнения', errors });
  }

  const v = result.value;

  if (findByIin.get(v.iin)) {
    removeUploaded(files);
    return res.status(409).json({ error: 'Заявка с таким ИИН уже подана. Повторная подача невозможна.' });
  }

  // Карта документов достижений: { a1: filename, ... }.
  const achievementDocs = {};
  for (const id of ACHIEVEMENT_IDS) {
    const fn = fileName(files, 'docAch_' + id);
    if (fn) achievementDocs[id] = fn;
  }

  try {
    insertApplication.run({
      created_at: new Date().toISOString(),
      full_name: v.full_name,
      iin: v.iin,
      region: v.region,
      phone: v.phone,
      school: v.school,
      total_ent: v.total_ent,
      ent_history: v.ent_history,
      ent_reading_literacy: v.ent_reading_literacy,
      ent_math_literacy: v.ent_math_literacy,
      subject1: v.subject1,
      subject2: v.subject2,
      subject1_score: v.subject1_score,
      subject2_score: v.subject2_score,
      study_form: v.study_form,
      op_group: v.op_group,
      university_code: v.university_code,
      creative_exam: v.creative_exam,
      grade5_count: v.grade5_count,
      grade4_count: v.grade4_count,
      grade3_count: v.grade3_count,
      gpa: v.gpa,
      achievement_codes: v.achievement_codes,
      quotas: JSON.stringify(v.quotas),
      achievements: JSON.stringify(v.achievements),
      doc_ent: fileName(files, 'docEnt'),
      doc_creative: fileName(files, 'docCreative'),
      achievement_docs: JSON.stringify(achievementDocs),
      ip: req.ip
    });
  } catch (e) {
    removeUploaded(files);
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
  const specialties = getSetting('specialties', []);
  const universities = getSetting('universities', []);
  const uniName = new Map(universities.map((u) => [String(u.code), u.short || u.name]));
  const spName = new Map(specialties.map((s) => [String(s.code), s.name]));

  const rows = selectAllForRanking.all().map((row) => ({
    ...row,
    quotas: safeParse(row.quotas),
    achievements: safeParse(row.achievements)
  }));

  const { items } = rankApplications(rows, weights, specialties);
  const totalGrants = totalConfiguredGrants(specialties);

  const list = items.map((e) => ({
    specialtyCode: e.row.op_group,
    specialtyName: spName.get(String(e.row.op_group)) || e.row.op_group,
    universityCode: e.row.university_code,
    universityName: uniName.get(String(e.row.university_code)) || e.row.university_code,
    rank: e.rank,
    grantsInGroup: e.grantsInGroup,
    fullName: e.row.full_name,
    iinMasked: maskIin(e.row.iin),
    score: e.score,
    isWinner: e.isWinner
  }));

  res.json({ published: true, totalGrants, applicants: list });
});

function safeParse(s) {
  try { return JSON.parse(s); } catch (e) { return {}; }
}

module.exports = router;
