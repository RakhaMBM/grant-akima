'use strict';

const { computeScore } = require('./scoring');

// Строим индекс количества грантов: specialtyCode -> universityCode -> grants.
function buildGrantIndex(specialties) {
  const idx = new Map();
  for (const sp of specialties || []) {
    if (!sp || !sp.code) continue;
    const uni = new Map();
    for (const u of sp.universities || []) {
      if (u && u.code != null) uni.set(String(u.code), Number(u.grants) || 0);
    }
    idx.set(String(sp.code), uni);
  }
  return idx;
}

function grantsFor(idx, opGroup, universityCode) {
  const uni = idx.get(String(opGroup));
  if (!uni) return 0;
  return uni.get(String(universityCode)) || 0;
}

// Сумма всех грантов, назначенных в справочнике специальностей (независимо от
// того, есть ли по группе поданные заявки).
function totalConfiguredGrants(specialties) {
  let total = 0;
  for (const sp of specialties || []) {
    for (const u of sp.universities || []) total += Number(u.grants) || 0;
  }
  return total;
}

/**
 * Ранжирование ВНУТРИ пары (специальность + вуз). Обладатели гранта —
 * top-N по баллу в своей группе, где N — количество грантов, назначенное
 * этому вузу в этой специальности.
 *
 * @param {Array} rows   строки заявок (snake_case, quotas/achievements — объекты)
 * @param {object} weights веса из настроек
 * @param {Array} specialties справочник специальностей с вузами и грантами
 * @returns {{ items: Array, totalGrants: number }}
 *   items — заявки с полями score, rank (в группе), isWinner, grantsInGroup,
 *   отсортированные по (специальность, вуз, ранг).
 */
function rankApplications(rows, weights, specialties) {
  const idx = buildGrantIndex(specialties);

  const enriched = rows.map((row) => ({
    row,
    score: computeScore(row, weights),
    groupKey: String(row.op_group) + '|' + String(row.university_code)
  }));

  // Группируем.
  const groups = new Map();
  for (const e of enriched) {
    if (!groups.has(e.groupKey)) groups.set(e.groupKey, []);
    groups.get(e.groupKey).push(e);
  }

  let totalGrants = 0;
  const out = [];
  for (const [, list] of groups) {
    // Сортировка внутри группы: балл по убыванию, при равенстве — кто раньше подал.
    list.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(a.row.created_at).localeCompare(String(b.row.created_at));
    });
    const grants = grantsFor(idx, list[0].row.op_group, list[0].row.university_code);
    totalGrants += grants;
    list.forEach((e, i) => {
      e.rank = i + 1;
      e.grantsInGroup = grants;
      e.isWinner = i < grants;
      out.push(e);
    });
  }

  // Единый порядок вывода: специальность, вуз, ранг в группе.
  out.sort((a, b) => {
    const s = String(a.row.op_group).localeCompare(String(b.row.op_group));
    if (s !== 0) return s;
    const u = String(a.row.university_code).localeCompare(String(b.row.university_code));
    if (u !== 0) return u;
    return a.rank - b.rank;
  });

  return { items: out, totalGrants };
}

module.exports = { rankApplications, buildGrantIndex, grantsFor, totalConfiguredGrants };
