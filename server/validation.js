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

  // Контактный телефон (обязательно). Нормализуем к цифрам (+ ведущий плюс).
  const phoneRaw = cleanStr(b.phone, 30);
  const phoneDigits = phoneRaw.replace(/[^\d]/g, '');
  if (phoneDigits.length < 10 || phoneDigits.length > 15) {
    errors.phone = 'Укажите корректный номер телефона';
  }

  // Школа окончания (обязательно).
  const school = cleanStr(b.school, 300);
  if (school.length < 2) errors.school = 'Выберите школу окончания';

  if (!isNum(b.totalEnt, 0, 140)) errors.totalEnt = 'Баллы ЕНТ: число от 0 до 140';

  // Баллы обязательных предметов ЕНТ.
  if (!isNum(b.entHistory, 0, 50)) errors.entHistory = 'Балл: число 0–50';
  if (!isNum(b.entReadingLiteracy, 0, 50)) errors.entReadingLiteracy = 'Балл: число 0–50';
  if (!isNum(b.entMathLiteracy, 0, 50)) errors.entMathLiteracy = 'Балл: число 0–50';

  const subject1 = cleanStr(b.subject1, 100);
  if (subject1.length < 1) errors.subject1 = 'Укажите 1 профильный предмет';
  const subject2 = cleanStr(b.subject2, 100);
  if (subject2.length < 1) errors.subject2 = 'Укажите 2 профильный предмет';
  if (!isNum(b.subject1Score, 0, 50)) errors.subject1Score = 'Балл 1 профильного: 0–50';
  if (!isNum(b.subject2Score, 0, 50)) errors.subject2Score = 'Балл 2 профильного: 0–50';

  const studyForm = cleanStr(b.studyForm, 20);
  if (!['полная', 'сокращенная'].includes(studyForm)) {
    errors.studyForm = 'Некорректная форма обучения';
  }

  const opGroup = cleanStr(b.opGroup, 50);
  if (opGroup.length < 1) errors.opGroup = 'Выберите специальность';
  const universityCode = cleanStr(b.universityCode, 50);
  if (universityCode.length < 1) errors.universityCode = 'Выберите университет';

  // Творческий экзамен — необязательно (по умолчанию 0).
  const hasCreative = !(b.creativeExam === '' || b.creativeExam == null);
  const creativeExam = hasCreative ? Number(b.creativeExam) : 0;
  if (!isNum(creativeExam, 0, 100)) errors.creativeExam = 'Балл творческого экзамена: 0–100';

  if (!isInt(b.grade5Count, 0, 100)) errors.grade5Count = "Количество оценок '5': целое 0–100";
  if (!isInt(b.grade4Count, 0, 100)) errors.grade4Count = "Количество оценок '4': целое 0–100";
  if (!isInt(b.grade3Count, 0, 100)) errors.grade3Count = "Количество оценок '3': целое 0–100";
  if (!isNum(b.gpa, 0, 5)) errors.gpa = 'Средний балл аттестата: число 0–5';

  const achievementCodes = cleanStr(b.achievementCodes, 300);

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
      phone: phoneRaw,
      school,
      total_ent: Number(b.totalEnt),
      ent_history: Number(b.entHistory),
      ent_reading_literacy: Number(b.entReadingLiteracy),
      ent_math_literacy: Number(b.entMathLiteracy),
      subject1,
      subject2,
      subject1_score: Number(b.subject1Score),
      subject2_score: Number(b.subject2Score),
      study_form: studyForm,
      op_group: opGroup,
      university_code: universityCode,
      creative_exam: creativeExam,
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

// Проверяет, что специальность и вуз существуют в справочнике и связаны.
// Возвращает объект ошибок (пустой — если всё в порядке).
function validateSpecialtyUniversity(opGroup, universityCode, specialties) {
  const errors = {};
  const sp = (specialties || []).find((s) => String(s.code) === String(opGroup));
  if (!sp) {
    errors.opGroup = 'Такой специальности нет в списке';
    return errors;
  }
  const uni = (sp.universities || []).find((u) => String(u.code) === String(universityCode));
  if (!uni) {
    errors.universityCode = 'Этот вуз недоступен для выбранной специальности';
  }
  return errors;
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

// ---------- Валидация справочников (правит администратор) ----------

const CODE_RE = /^[A-Za-zА-Яа-я0-9\-]{1,20}$/;

function validateUniversities(input) {
  if (!Array.isArray(input)) return { ok: false, error: 'Ожидался список вузов', value: null };
  const out = [];
  const seen = new Set();
  for (const u of input) {
    const code = cleanStr(u && u.code, 20);
    const name = cleanStr(u && u.name, 300);
    const short = cleanStr(u && u.short, 120);
    if (!CODE_RE.test(code)) return { ok: false, error: 'Некорректный код вуза: ' + code, value: null };
    if (name.length < 2) return { ok: false, error: 'Укажите название вуза (код ' + code + ')', value: null };
    if (seen.has(code)) return { ok: false, error: 'Повторяющийся код вуза: ' + code, value: null };
    seen.add(code);
    out.push({ code, short: short || name, name });
  }
  return { ok: true, error: null, value: out };
}

function validateSpecialties(input, universities) {
  if (!Array.isArray(input)) return { ok: false, error: 'Ожидался список специальностей', value: null };
  const uniCodes = new Set((universities || []).map((u) => String(u.code)));
  const out = [];
  const seen = new Set();
  for (const s of input) {
    const code = cleanStr(s && s.code, 20);
    const name = cleanStr(s && s.name, 200);
    if (!CODE_RE.test(code)) return { ok: false, error: 'Некорректный код специальности: ' + code, value: null };
    if (name.length < 2) return { ok: false, error: 'Укажите название специальности (код ' + code + ')', value: null };
    if (seen.has(code)) return { ok: false, error: 'Повторяющийся код специальности: ' + code, value: null };
    seen.add(code);

    const list = Array.isArray(s.universities) ? s.universities : [];
    if (!list.length) return { ok: false, error: 'У специальности «' + name + '» нет вузов', value: null };
    const unis = [];
    const seenUni = new Set();
    for (const u of list) {
      const ucode = cleanStr(u && u.code, 20);
      if (!uniCodes.has(ucode)) return { ok: false, error: 'Вуз ' + ucode + ' не найден в справочнике', value: null };
      if (seenUni.has(ucode)) return { ok: false, error: 'Вуз ' + ucode + ' указан дважды в специальности «' + name + '»', value: null };
      seenUni.add(ucode);
      const grants = Number(u && u.grants);
      if (!Number.isInteger(grants) || grants < 0 || grants > 100000) {
        return { ok: false, error: 'Количество грантов для вуза ' + ucode + ': целое 0–100000', value: null };
      }
      unis.push({ code: ucode, grants });
    }
    out.push({ code, name, universities: unis });
  }
  return { ok: true, error: null, value: out };
}

function validateSchools(input) {
  if (!Array.isArray(input)) return { ok: false, error: 'Ожидался список школ', value: null };
  const out = [];
  const seen = new Set();
  for (const s of input) {
    const name = cleanStr(s, 300);
    if (name.length < 2) continue; // пустые пропускаем
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return { ok: true, error: null, value: out };
}

module.exports = {
  validateIIN,
  validateApplication,
  validateSpecialtyUniversity,
  validateWeights,
  validateGrantCount,
  validateAdminInput,
  validateUniversities,
  validateSpecialties,
  validateSchools,
  BASE_WEIGHT_KEYS
};
