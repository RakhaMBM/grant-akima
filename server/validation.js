'use strict';

const {
  QUOTA_IDS,
  ACHIEVEMENT_IDS,
  BASE_WEIGHT_KEYS,
  WEIGHT_KEYS
} = require('./constants');

// ---------- Базовые помощники ----------

function asString(v) {
  return typeof v === 'string' ? v : (v == null ? '' : String(v));
}

function cleanStr(v, max) {
  return asString(v).trim().slice(0, max);
}

function isInt(v, min, max) {
  const x = Number(v);
  return Number.isInteger(x) && x >= min && x <= max;
}

function isNum(v, min, max) {
  const x = Number(v);
  return Number.isFinite(x) && x >= min && x <= max;
}

// ---------- Проверка ИИН (Казахстан): 12 цифр + контрольная сумма ----------

function validateIIN(iin) {
  if (!/^\d{12}$/.test(iin)) return false;
  const d = iin.split('').map(Number);
  const w1 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const w2 = [3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2];

  let sum = 0;
  for (let i = 0; i < 11; i++) sum += d[i] * w1[i];
  let control = sum % 11;

  if (control === 10) {
    sum = 0;
    for (let i = 0; i < 11; i++) sum += d[i] * w2[i];
    control = sum % 11;
    if (control === 10) return false;
  }
  return control === d[11];
}

// ---------- Валидация анкеты ----------

/**
 * Возвращает { ok, errors, value }.
 * value — очищенный объект в snake_case, готовый к вставке в БД.
 */
function validateApplication(body) {
  const errors = {};
  const b = body && typeof body === 'object' ? body : {};

  const fullName = cleanStr(b.fullName, 200);
  if (fullName.length < 3) errors.fullName = 'Укажите ФИО полностью';
  else if (!/^[А-Яа-яЁёҚқҒғҰұҮүӘәІіҢңӨөҺһA-Za-z\s.\-']+$/.test(fullName)) {
    errors.fullName = 'ФИО содержит недопустимые символы';
  }

  const iin = cleanStr(b.iin, 12);
  if (!validateIIN(iin)) errors.iin = 'Некорректный ИИН (12 цифр, проверьте контрольную сумму)';

  const region = cleanStr(b.region, 200);
  if (region.length < 2) errors.region = 'Укажите населённый пункт / регион';

  if (!isNum(b.totalEnt, 0, 140)) errors.totalEnt = 'Баллы ЕНТ: число от 0 до 140';

  const subject1 = cleanStr(b.subject1, 100);
  if (subject1.length < 1) errors.subject1 = 'Укажите 1 профильный предмет';
  const subject2 = cleanStr(b.subject2, 100);
  if (subject2.length < 1) errors.subject2 = 'Укажите 2 профильный предмет';

  const studyForm = cleanStr(b.studyForm, 20);
  if (!['полная', 'сокращенная'].includes(studyForm)) {
    errors.studyForm = 'Некорректная форма обучения';
  }

  const opGroup = cleanStr(b.opGroup, 50);
  if (opGroup.length < 1) errors.opGroup = 'Укажите группу образовательных программ';
  const universityCode = cleanStr(b.universityCode, 50);
  if (universityCode.length < 1) errors.universityCode = 'Укажите код университета';

  // Творческий экзамен — необязательно (по умолчанию 0).
  const creativeExam1 = b.creativeExam1 === '' || b.creativeExam1 == null ? 0 : Number(b.creativeExam1);
  if (!isNum(creativeExam1, 0, 100)) errors.creativeExam1 = 'Балл творческого экзамена: 0–100';
  const creativeExam2 = b.creativeExam2 === '' || b.creativeExam2 == null ? 0 : Number(b.creativeExam2);
  if (!isNum(creativeExam2, 0, 100)) errors.creativeExam2 = 'Балл творческого экзамена: 0–100';

  if (!isInt(b.grade5Count, 0, 100)) errors.grade5Count = "Количество оценок '5': целое 0–100";
  if (!isInt(b.grade4Count, 0, 100)) errors.grade4Count = "Количество оценок '4': целое 0–100";
  if (!isInt(b.grade3Count, 0, 100)) errors.grade3Count = "Количество оценок '3': целое 0–100";
  if (!isNum(b.gpa, 0, 5)) errors.gpa = 'Средний балл аттестата: число 0–5';

  const achievementCodes = cleanStr(b.achievementCodes, 200);

  // Квоты/достижения — только известные id, только булевы значения.
  const quotas = {};
  for (const id of QUOTA_IDS) {
    quotas[id] = !!(b.quotas && b.quotas[id]);
  }
  const achievements = {};
  for (const id of ACHIEVEMENT_IDS) {
    achievements[id] = !!(b.achievements && b.achievements[id]);
  }

  const ok = Object.keys(errors).length === 0;
  if (!ok) return { ok, errors, value: null };

  return {
    ok: true,
    errors: {},
    value: {
      full_name: fullName,
      iin,
      region,
      total_ent: Number(b.totalEnt),
      subject1,
      subject2,
      study_form: studyForm,
      op_group: opGroup,
      university_code: universityCode,
      creative_exam1: creativeExam1,
      creative_exam2: creativeExam2,
      grade5_count: Number(b.grade5Count),
      grade4_count: Number(b.grade4Count),
      grade3_count: Number(b.grade3Count),
      gpa: Number(b.gpa),
      achievement_codes: achievementCodes,
      quotas,
      achievements
    }
  };
}

// ---------- Валидация настроек отбора ----------

function validateWeights(input) {
  const errors = {};
  const out = {};
  const src = input && typeof input === 'object' ? input : {};

  for (const key of WEIGHT_KEYS) {
    if (!(key in src)) {
      errors[key] = 'Отсутствует значение';
      continue;
    }
    const x = Number(src[key]);
    if (!Number.isFinite(x) || x < -10000 || x > 10000) {
      errors[key] = 'Должно быть числом от -10000 до 10000';
    } else {
      out[key] = x;
    }
  }
  return { ok: Object.keys(errors).length === 0, errors, value: out };
}

function validateGrantCount(v) {
  return isInt(v, 0, 1000000);
}

// ---------- Валидация данных администратора ----------

function validateAdminInput(body) {
  const errors = {};
  const b = body && typeof body === 'object' ? body : {};

  const username = cleanStr(b.username, 50).toLowerCase();
  if (!/^[a-z0-9_.-]{3,50}$/.test(username)) {
    errors.username = 'Логин: 3–50 символов (латиница, цифры, _ . -)';
  }

  const password = asString(b.password);
  if (password.length < 10 || password.length > 200) {
    errors.password = 'Пароль: от 10 до 200 символов';
  }

  const role = cleanStr(b.role, 20) || 'viewer';
  if (!['admin', 'viewer'].includes(role)) {
    errors.role = 'Роль: admin или viewer';
  }

  const ok = Object.keys(errors).length === 0;
  return { ok, errors, value: ok ? { username, password, role } : null };
}

module.exports = {
  validateIIN,
  validateApplication,
  validateWeights,
  validateGrantCount,
  validateAdminInput,
  BASE_WEIGHT_KEYS
};
