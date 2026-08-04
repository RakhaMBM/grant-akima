'use strict';

const { QUOTA_IDS, ACHIEVEMENT_IDS } = require('./constants');

const n = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

/**
 * Итоговый балл считается ТОЛЬКО на сервере. Клиент никогда не присылает балл —
 * он присылает только исходные данные анкеты, а веса берутся из настроек в БД.
 *
 * @param {object} app  — заявка (поля в snake_case как в БД), quotas/achievements — объекты-флаги
 * @param {object} weights — текущие веса из настроек
 * @returns {number}
 */
function computeScore(app, weights) {
  const w = weights || {};
  // Балл ЕНТ + балл творческого экзамена (баллы по отдельным предметам ЕНТ
  // хранятся для проверки и в итоговый балл повторно не входят).
  const creative = app.creative_exam != null
    ? n(app.creative_exam)
    : n(app.creative_exam1) + n(app.creative_exam2);
  let score = n(app.total_ent) + creative;

  score += n(app.grade5_count) * n(w.grade5);
  score += n(app.grade4_count) * n(w.grade4);
  score += n(app.grade3_count) * n(w.grade3);
  score += n(app.gpa) * n(w.gpaMultiplier);

  const quotas = app.quotas || {};
  const achievements = app.achievements || {};

  for (const id of QUOTA_IDS) {
    if (quotas[id]) score += n(w[id]);
  }
  for (const id of ACHIEVEMENT_IDS) {
    if (achievements[id]) score += n(w[id]);
  }

  return Math.round(score * 100) / 100;
}

module.exports = { computeScore };
