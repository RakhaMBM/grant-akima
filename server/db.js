'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');
const {
  DEFAULT_WEIGHTS,
  UNIVERSITIES,
  SPECIALTIES,
  SCHOOLS
} = require('./constants');

// Гарантируем, что папка под БД существует.
const dir = path.dirname(config.dbPath);
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS applications (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at      TEXT    NOT NULL,
    full_name       TEXT    NOT NULL,
    iin             TEXT    NOT NULL UNIQUE,
    region          TEXT    NOT NULL,
    total_ent       REAL    NOT NULL,
    subject1        TEXT    NOT NULL,
    subject2        TEXT    NOT NULL,
    study_form      TEXT    NOT NULL,
    op_group        TEXT    NOT NULL,
    university_code TEXT    NOT NULL,
    phone           TEXT    NOT NULL DEFAULT '',
    school          TEXT    NOT NULL DEFAULT '',
    ent_history            REAL NOT NULL DEFAULT 0,
    ent_reading_literacy   REAL NOT NULL DEFAULT 0,
    ent_math_literacy      REAL NOT NULL DEFAULT 0,
    subject1_score  REAL    NOT NULL DEFAULT 0,
    subject2_score  REAL    NOT NULL DEFAULT 0,
    creative_exam   REAL    NOT NULL DEFAULT 0,
    creative_exam1  REAL    NOT NULL DEFAULT 0,
    creative_exam2  REAL    NOT NULL DEFAULT 0,
    grade5_count    INTEGER NOT NULL DEFAULT 0,
    grade4_count    INTEGER NOT NULL DEFAULT 0,
    grade3_count    INTEGER NOT NULL DEFAULT 0,
    gpa             REAL    NOT NULL DEFAULT 0,
    achievement_codes TEXT,
    quotas          TEXT    NOT NULL DEFAULT '{}',
    achievements    TEXT    NOT NULL DEFAULT '{}',
    doc_ent         TEXT,
    doc_creative    TEXT,
    achievement_docs TEXT   NOT NULL DEFAULT '{}',
    ip              TEXT
  );

  CREATE TABLE IF NOT EXISTS admins (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'admin',
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// ---------- Миграция: добавляем недостающие колонки в старую БД ----------
// CREATE TABLE IF NOT EXISTS не изменяет существующую таблицу, поэтому новые
// поля дозаливаем через ALTER TABLE (SQLite не поддерживает ADD COLUMN IF NOT
// EXISTS, поэтому проверяем список колонок вручную).
function migrateApplications() {
  const existing = new Set(
    db.prepare("PRAGMA table_info('applications')").all().map((c) => c.name)
  );
  const additions = [
    ["phone", "TEXT NOT NULL DEFAULT ''"],
    ["school", "TEXT NOT NULL DEFAULT ''"],
    ['ent_history', 'REAL NOT NULL DEFAULT 0'],
    ['ent_reading_literacy', 'REAL NOT NULL DEFAULT 0'],
    ['ent_math_literacy', 'REAL NOT NULL DEFAULT 0'],
    ['subject1_score', 'REAL NOT NULL DEFAULT 0'],
    ['subject2_score', 'REAL NOT NULL DEFAULT 0'],
    ['creative_exam', 'REAL NOT NULL DEFAULT 0'],
    ['doc_ent', 'TEXT'],
    ['doc_creative', 'TEXT'],
    ['achievement_docs', "TEXT NOT NULL DEFAULT '{}'"]
  ];
  for (const [name, def] of additions) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE applications ADD COLUMN ${name} ${def};`);
    }
  }
}
migrateApplications();

// ---------- Помощники для настроек ----------

const _getSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
const _setSetting = db.prepare(
  'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
);

function getSetting(key, fallback) {
  const row = _getSetting.get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch (e) {
    return fallback;
  }
}

function setSetting(key, value) {
  _setSetting.run(key, JSON.stringify(value));
}

// Засеваем значения по умолчанию, если их ещё нет.
function initSetting(key, value) {
  if (!_getSetting.get(key)) setSetting(key, value);
}
initSetting('weights', DEFAULT_WEIGHTS);
initSetting('grantCount', 50);
initSetting('isRanked', false);
initSetting('universities', UNIVERSITIES);
initSetting('specialties', SPECIALTIES);
initSetting('schools', SCHOOLS);

module.exports = { db, getSetting, setSetting };
