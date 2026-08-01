'use strict';

/**
 * Сквозной (end-to-end) тест портала грантов.
 *
 * Поднимает НАСТОЯЩЕЕ приложение (server/server.js) на эфемерном порту против
 * временной базы SQLite и прогоняет весь пользовательский путь через HTTP —
 * точно так же, как это делает браузер: куки, CSRF-заголовок, сессии.
 *
 * Запуск:  npm test
 *
 * Зависимости не требуются — используется встроенный test runner Node (node:test)
 * и глобальный fetch (Node 18+). Для изоляции rate-limit каждый «пользователь»
 * ходит со своего X-Forwarded-For (TRUST_PROXY=1).
 */

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// --- Окружение ДО загрузки приложения (config/db читают env при require) ---
const TMP_DB = path.join(os.tmpdir(), `grant-e2e-${process.pid}-${Date.now()}.db`);
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-secret-'.padEnd(64, 'x');
process.env.DB_PATH = TMP_DB;
process.env.TRUST_PROXY = '1'; // чтобы X-Forwarded-For управлял req.ip (изоляция rate-limit)

const app = require('../server/server');
const { db } = require('../server/db');
const bcrypt = require('bcryptjs');

let server;
let baseUrl;

// ---------------------------------------------------------------------------
// Помощники
// ---------------------------------------------------------------------------

// Контрольная цифра ИИН (повтор серверной логики — для генерации валидных ИИН).
function iinControl(first11) {
  const d = first11.split('').map(Number);
  const w1 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const w2 = [3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2];
  let sum = 0;
  for (let i = 0; i < 11; i++) sum += d[i] * w1[i];
  let c = sum % 11;
  if (c === 10) {
    sum = 0;
    for (let i = 0; i < 11; i++) sum += d[i] * w2[i];
    c = sum % 11;
    if (c === 10) return null;
  }
  return c;
}

// Пул уникальных валидных ИИН, раздаётся тестам по срезам (никаких коллизий).
function generateIins(count, startSeed = 100000000000) {
  const out = [];
  let s = startSeed;
  while (out.length < count) {
    const first11 = String(s).slice(-11).padStart(11, '0');
    const c = iinControl(first11);
    if (c !== null) out.push(first11 + String(c));
    s++;
  }
  return out;
}
const IINS = generateIins(60);
let iinCursor = 0;
const nextIin = () => IINS[iinCursor++];

// Полностью валидная анкета; overrides перекрывают отдельные поля.
function application(overrides = {}) {
  return {
    fullName: 'Иванов Иван Иванович',
    iin: nextIin(),
    region: 'Семей',
    totalEnt: 100,
    subject1: 'Математика',
    subject2: 'Физика',
    studyForm: 'полная',
    opGroup: 'B001',
    universityCode: 'KZ01',
    creativeExam1: '',
    creativeExam2: '',
    grade5Count: 0,
    grade4Count: 0,
    grade3Count: 0,
    gpa: 3,
    achievementCodes: '',
    quotas: {},
    achievements: {},
    ...overrides
  };
}

// HTTP-клиент с cookie-jar и авто-CSRF (эмулирует браузер). ip → X-Forwarded-For.
function createClient(ip) {
  const jar = new Map();

  function cookieHeader() {
    return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async function request(method, urlPath, { json, headers = {} } = {}) {
    const h = { ...headers };
    if (ip) h['X-Forwarded-For'] = ip;
    if (jar.size) h['Cookie'] = cookieHeader();
    // Мутирующие запросы: double-submit — заголовок должен совпасть с кукой.
    // Не перезаписываем токен, если вызывающий задал его явно (для CSRF-негатива).
    if (method !== 'GET' && jar.has('csrfToken') && !('X-CSRF-Token' in h)) {
      h['X-CSRF-Token'] = jar.get('csrfToken');
    }

    let body;
    if (json !== undefined) {
      h['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    }

    const res = await fetch(baseUrl + urlPath, { method, headers: h, body, redirect: 'manual' });

    for (const raw of res.headers.getSetCookie()) {
      const pair = raw.split(';', 1)[0];
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === '') jar.delete(name); // очистка куки (logout)
      else jar.set(name, value);
    }

    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }

  return {
    jar,
    raw: request,
    get: (p, o) => request('GET', p, o),
    post: (p, o) => request('POST', p, o),
    put: (p, o) => request('PUT', p, o),
    del: (p, o) => request('DELETE', p, o),
    // Получить CSRF-куку (любой /api-запрос её выставляет).
    async primeCsrf() { await request('GET', '/api/public/config'); return this; }
  };
}

// Вход админа: сидируем CSRF, логинимся, возвращаем клиента с активной сессией.
async function loginAs(username, password, ip) {
  const c = createClient(ip);
  await c.primeCsrf();
  const res = await c.post('/api/admin/login', { json: { username, password } });
  assert.equal(res.status, 200, `логин ${username}: ${JSON.stringify(res.data)}`);
  return c;
}

const ADMIN = { username: 'root', password: 'StrongPass123' };
const VIEWER = { username: 'watcher', password: 'ViewerPass123' };

// ---------------------------------------------------------------------------
// Жизненный цикл
// ---------------------------------------------------------------------------

test.before(async () => {
  // Сидируем администраторов напрямую в ту же БД.
  const insert = db.prepare(
    'INSERT INTO admins (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)'
  );
  insert.run(ADMIN.username, bcrypt.hashSync(ADMIN.password, 12), 'admin', new Date().toISOString());
  insert.run(VIEWER.username, bcrypt.hashSync(VIEWER.password, 12), 'viewer', new Date().toISOString());

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(TMP_DB + suffix); } catch { /* нет файла — ок */ }
  }
});

// ---------------------------------------------------------------------------
// 1. Доступность сайта
// ---------------------------------------------------------------------------

test('здоровье API и отдача фронтенда', async () => {
  const c = createClient('10.0.0.1');

  const health = await c.get('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.data, { ok: true });

  const page = await c.get('/');
  assert.equal(page.status, 200);
  assert.match(String(page.data), /<!DOCTYPE html>/i);

  // Публичный config отдаёт квоты/достижения, но НЕ веса (их нельзя раскрывать).
  const cfg = await c.get('/api/public/config');
  assert.equal(cfg.status, 200);
  assert.ok(Array.isArray(cfg.data.quotas) && cfg.data.quotas.length > 0);
  assert.ok(Array.isArray(cfg.data.achievements) && cfg.data.achievements.length > 0);
  assert.equal(cfg.data.resultsPublished, false);
  assert.equal('weights' in cfg.data, false, 'веса не должны раскрываться публично');
});

// ---------------------------------------------------------------------------
// 2. Подача заявки и валидация
// ---------------------------------------------------------------------------

test('успешная подача заявки возвращает 201', async () => {
  const c = createClient('10.1.0.1');
  await c.primeCsrf();
  const res = await c.post('/api/public/applications', { json: application() });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.deepEqual(res.data, { ok: true });
});

test('подача без CSRF-заголовка отклоняется 403', async () => {
  const c = createClient('10.1.0.2');
  await c.primeCsrf();
  // Обходим авто-CSRF: удаляем куку, чтобы клиент не выставил заголовок.
  const csrf = c.jar.get('csrfToken');
  c.jar.delete('csrfToken');
  const res = await c.post('/api/public/applications', { json: application() });
  assert.equal(res.status, 403);
  c.jar.set('csrfToken', csrf);
});

test('CSRF: заголовок не совпадает с кукой → 403', async () => {
  const c = createClient('10.1.0.3');
  await c.primeCsrf();
  const res = await c.post('/api/public/applications', {
    json: application(),
    headers: { 'X-CSRF-Token': 'f'.repeat(64) } // валидный формат, но не равен куке
  });
  assert.equal(res.status, 403);
});

test('невалидный ИИН (контрольная сумма) → 400 с ошибкой поля iin', async () => {
  const c = createClient('10.1.0.4');
  await c.primeCsrf();
  const res = await c.post('/api/public/applications', {
    json: application({ iin: '123456789012' }) // не проходит контрольную сумму
  });
  assert.equal(res.status, 400);
  assert.ok(res.data.errors && res.data.errors.iin, 'ожидалась ошибка по полю iin');
});

test('пропущенные/некорректные поля → 400 с перечнем ошибок', async () => {
  const c = createClient('10.1.0.5');
  await c.primeCsrf();
  const res = await c.post('/api/public/applications', {
    json: application({ fullName: 'X', totalEnt: 999, studyForm: 'заочная', gpa: 9 })
  });
  assert.equal(res.status, 400);
  assert.ok(res.data.errors.fullName);
  assert.ok(res.data.errors.totalEnt);
  assert.ok(res.data.errors.studyForm);
  assert.ok(res.data.errors.gpa);
});

test('повторная подача с тем же ИИН → 409', async () => {
  const c = createClient('10.1.0.6');
  await c.primeCsrf();
  const iin = nextIin();
  const first = await c.post('/api/public/applications', { json: application({ iin }) });
  assert.equal(first.status, 201);
  const second = await c.post('/api/public/applications', { json: application({ iin }) });
  assert.equal(second.status, 409);
});

// ---------------------------------------------------------------------------
// 3. Аутентификация и авторизация админов
// ---------------------------------------------------------------------------

test('вход с неверным паролем → 401', async () => {
  const c = createClient('10.2.0.1');
  await c.primeCsrf();
  const res = await c.post('/api/admin/login', {
    json: { username: ADMIN.username, password: 'wrong-password' }
  });
  assert.equal(res.status, 401);
});

test('защищённые эндпоинты без сессии → 401', async () => {
  const c = createClient('10.2.0.2');
  const res = await c.get('/api/admin/applications');
  assert.equal(res.status, 401);
});

test('успешный вход админа даёт доступ к /me и /applications', async () => {
  const admin = await loginAs(ADMIN.username, ADMIN.password, '10.2.0.3');
  const me = await admin.get('/api/admin/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.username, ADMIN.username);
  assert.equal(me.data.role, 'admin');

  const apps = await admin.get('/api/admin/applications');
  assert.equal(apps.status, 200);
  assert.ok(typeof apps.data.count === 'number');
});

test('viewer имеет доступ на чтение, но не может менять настройки/админов', async () => {
  const viewer = await loginAs(VIEWER.username, VIEWER.password, '10.2.0.4');

  const apps = await viewer.get('/api/admin/applications'); // requireAuth — ок
  assert.equal(apps.status, 200);

  const settings = await viewer.put('/api/admin/settings', {
    json: { weights: {}, grantCount: 10 }
  });
  assert.equal(settings.status, 403, 'viewer не должен менять настройки');

  const admins = await viewer.get('/api/admin/admins'); // requireRole('admin')
  assert.equal(admins.status, 403);
});

test('logout завершает сессию', async () => {
  const admin = await loginAs(ADMIN.username, ADMIN.password, '10.2.0.5');
  const out = await admin.post('/api/admin/logout');
  assert.equal(out.status, 200);
  const after = await admin.get('/api/admin/me');
  assert.equal(after.status, 401, 'после logout сессия недействительна');
});

// ---------------------------------------------------------------------------
// 4. Серверный расчёт баллов, ранжирование и публикация (главный путь)
// ---------------------------------------------------------------------------

test('расчёт баллов, ранжирование и публикация результатов', async () => {
  const admin = await loginAs(ADMIN.username, ADMIN.password, '10.3.0.1');

  // Изолируем ранжирование: убираем заявки, накопившиеся в предыдущих тестах,
  // чтобы абсолютные ранги были детерминированными.
  db.exec('DELETE FROM applications');

  // Фиксируем известные веса (не полагаемся на дефолт БД).
  const weights = {
    grade5: 2, grade4: 1, grade3: 0, gpaMultiplier: 10,
    q1: 5, q2: 5, q3: 5, q4: 5, q5: 5, q6: 5, q7: 5, q8: 5, q9: 5,
    a1: 10, a2: 10, a3: 10, a4: 10, a5: 10, a6: 10,
    a7: 10, a8: 10, a9: 10, a10: 10, a11: 10, a12: 10
  };
  const set = await admin.put('/api/admin/settings', { json: { weights, grantCount: 2 } });
  assert.equal(set.status, 200);
  assert.equal(set.data.grantCount, 2);

  // Три заявки с заранее посчитанными вручную баллами.
  const applicants = [
    {
      name: 'Кандидат Б',
      body: application({ fullName: 'Кандидат Б', totalEnt: 100, gpa: 3 }),
      expected: 100 + 3 * 10 // = 130
    },
    {
      name: 'Кандидат А',
      body: application({
        fullName: 'Кандидат А', totalEnt: 120,
        grade5Count: 10, grade4Count: 5, grade3Count: 3, gpa: 4.5,
        quotas: { q3: true }, achievements: { a1: true }
      }),
      // 120 + 10*2 + 5*1 + 0 + 4.5*10 + 5 + 10 = 205
      expected: 120 + 20 + 5 + 45 + 5 + 10
    },
    {
      name: 'Кандидат В',
      body: application({
        fullName: 'Кандидат В', totalEnt: 140, grade5Count: 20, gpa: 5
      }),
      // 140 + 20*2 + 5*10 = 230
      expected: 140 + 40 + 50
    }
  ];

  for (const a of applicants) {
    const submitter = createClient(`10.3.9.${applicants.indexOf(a) + 1}`);
    await submitter.primeCsrf();
    const r = await submitter.post('/api/public/applications', { json: a.body });
    assert.equal(r.status, 201, `подача ${a.name}: ${JSON.stringify(r.data)}`);
  }

  // Админ видит правильные баллы и ранжирование (по убыванию).
  const list = await admin.get('/api/admin/applications');
  assert.equal(list.status, 200);
  const byName = Object.fromEntries(list.data.applicants.map((x) => [x.fullName, x]));
  for (const a of applicants) {
    assert.equal(byName[a.name].score, a.expected, `балл ${a.name}`);
  }
  // Порядок: В(230) > А(205) > Б(130); ранги и признак победителя (grantCount=2).
  assert.equal(byName['Кандидат В'].rank, 1);
  assert.equal(byName['Кандидат А'].rank, 2);
  assert.equal(byName['Кандидат Б'].rank, 3);
  assert.equal(byName['Кандидат В'].isWinner, true);
  assert.equal(byName['Кандидат А'].isWinner, true);
  assert.equal(byName['Кандидат Б'].isWinner, false);

  // До публикации публичные результаты закрыты.
  const closed = await createClient('10.3.0.2').get('/api/public/results');
  assert.equal(closed.status, 403);
  assert.equal(closed.data.published, false);

  // Публикуем.
  const pub = await admin.post('/api/admin/publish');
  assert.equal(pub.status, 200);
  assert.equal(pub.data.isRanked, true);

  // Публичные результаты: маскированный ИИН, без сырого iin, корректные победители.
  const results = await createClient('10.3.0.3').get('/api/public/results');
  assert.equal(results.status, 200);
  assert.equal(results.data.published, true);
  assert.equal(results.data.grantCount, 2);
  const top = results.data.applicants[0];
  assert.equal(top.fullName, 'Кандидат В');
  assert.equal(top.rank, 1);
  assert.equal(top.isWinner, true);
  assert.match(top.iinMasked, /^\d{6}••••••$/, 'ИИН должен быть замаскирован');
  assert.equal('iin' in top, false, 'сырой ИИН не должен утекать наружу');
  assert.equal('score' in top, true);

  // Снимаем публикацию — результаты снова закрыты.
  const unpub = await admin.post('/api/admin/unpublish');
  assert.equal(unpub.status, 200);
  const closedAgain = await createClient('10.3.0.4').get('/api/public/results');
  assert.equal(closedAgain.status, 403);
});

test('изменение весов меняет ранжирование', async () => {
  const admin = await loginAs(ADMIN.username, ADMIN.password, '10.3.1.1');
  // Обнуляем всё, кроме gpaMultiplier — порядок должен определяться только GPA.
  const weights = {
    grade5: 0, grade4: 0, grade3: 0, gpaMultiplier: 100,
    q1: 0, q2: 0, q3: 0, q4: 0, q5: 0, q6: 0, q7: 0, q8: 0, q9: 0,
    a1: 0, a2: 0, a3: 0, a4: 0, a5: 0, a6: 0,
    a7: 0, a8: 0, a9: 0, a10: 0, a11: 0, a12: 0
  };
  const set = await admin.put('/api/admin/settings', { json: { weights, grantCount: 1 } });
  assert.equal(set.status, 200);

  const list = await admin.get('/api/admin/applications');
  const byName = Object.fromEntries(list.data.applicants.map((x) => [x.fullName, x]));
  // Кандидат А: 120 + 4.5*100 = 570; В: 140 + 5*100 = 640; Б: 100 + 3*100 = 400.
  assert.equal(byName['Кандидат В'].score, 640);
  assert.equal(byName['Кандидат А'].score, 570);
  assert.equal(byName['Кандидат Б'].score, 400);
  assert.equal(byName['Кандидат В'].rank, 1);
});

test('невалидные веса отклоняются 400', async () => {
  const admin = await loginAs(ADMIN.username, ADMIN.password, '10.3.2.1');
  const res = await admin.put('/api/admin/settings', {
    json: { weights: { grade5: 'много' }, grantCount: 5 }
  });
  assert.equal(res.status, 400);
});

// ---------------------------------------------------------------------------
// 5. Управление администраторами
// ---------------------------------------------------------------------------

test('admin может создать и удалить другого администратора', async () => {
  const admin = await loginAs(ADMIN.username, ADMIN.password, '10.4.0.1');
  const created = await admin.post('/api/admin/admins', {
    json: { username: 'temp_user', password: 'TempPass1234', role: 'viewer' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.username, 'temp_user');

  const dup = await admin.post('/api/admin/admins', {
    json: { username: 'temp_user', password: 'TempPass1234', role: 'viewer' }
  });
  assert.equal(dup.status, 409, 'повторный логин запрещён');

  const del = await admin.del(`/api/admin/admins/${created.data.id}`);
  assert.equal(del.status, 200);
});

test('нельзя удалить собственную учётную запись', async () => {
  const admin = await loginAs(ADMIN.username, ADMIN.password, '10.4.0.2');
  const me = await admin.get('/api/admin/me');
  const res = await admin.del(`/api/admin/admins/${me.data.id}`);
  assert.equal(res.status, 400);
});

// ---------------------------------------------------------------------------
// 6. Rate limiting (анти-флуд / анти-подбор)
// ---------------------------------------------------------------------------

test('лимит подачи заявок: >10 с одного IP → 429', async () => {
  const c = createClient('10.5.0.1'); // выделенный IP под этот тест
  await c.primeCsrf();
  let got429 = false;
  for (let i = 0; i < 12; i++) {
    const res = await c.post('/api/public/applications', { json: application() });
    if (res.status === 429) { got429 = true; break; }
  }
  assert.ok(got429, 'ожидался 429 после превышения лимита подачи');
});

test('лимит входа: >10 неверных попыток с одного IP → 429', async () => {
  const c = createClient('10.5.0.2');
  await c.primeCsrf();
  let got429 = false;
  for (let i = 0; i < 12; i++) {
    const res = await c.post('/api/admin/login', {
      json: { username: ADMIN.username, password: 'nope' }
    });
    if (res.status === 429) { got429 = true; break; }
    assert.equal(res.status, 401);
  }
  assert.ok(got429, 'ожидался 429 после превышения лимита входа');
});
