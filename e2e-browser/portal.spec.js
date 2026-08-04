'use strict';

/**
 * Браузерные сквозные тесты портала грантов (Playwright).
 * Кликают по НАСТОЯЩЕМУ интерфейсу (public/index.html + app.js) в Chromium:
 * подача анкеты, валидация, вход администратора, публикация и просмотр результатов.
 *
 * Сервер и БД поднимает e2e-browser/serve.js (см. playwright.config.js).
 * Запуск:  npm run test:e2e
 */

const { test, expect } = require('@playwright/test');

// --- Генерация валидных ИИН (та же контрольная сумма, что на сервере) ---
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
function validIin(seed) {
  let s = seed;
  for (;;) {
    const first11 = String(s).slice(-11).padStart(11, '0');
    const c = iinControl(first11);
    if (c !== null) return first11 + String(c);
    s++;
  }
}

const FAKE_PDF = { name: 'doc.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') };

// Заполнить анкету валидными данными. overrides перекрывают отдельные поля.
async function fillApplication(page, data = {}) {
  const v = {
    fullName: 'Тестов Тест Тестович',
    iin: validIin(700000000000),
    phone: '+7 701 123 4567',
    region: 'Семей',
    school: 'г. Семей, Гимназия № 5 имени Шакарима',
    totalEnt: '120',
    entHistory: '18',
    entReadingLiteracy: '9',
    entMathLiteracy: '8',
    subject1: 'Математика',
    subject1Score: '38',
    subject2: 'Физика',
    subject2Score: '29',
    studyForm: 'полная',
    opGroup: 'B001',
    universityCode: '042',
    grade5Count: '10',
    grade4Count: '5',
    grade3Count: '0',
    gpa: '4.5',
    ...data
  };
  await page.fill('input[name="fullName"]', v.fullName);
  await page.fill('input[name="iin"]', v.iin);
  await page.fill('input[name="phone"]', v.phone);
  await page.fill('input[name="region"]', v.region);
  await page.selectOption('select[name="school"]', v.school);
  await page.fill('input[name="totalEnt"]', String(v.totalEnt));
  await page.fill('input[name="entHistory"]', String(v.entHistory));
  await page.fill('input[name="entReadingLiteracy"]', String(v.entReadingLiteracy));
  await page.fill('input[name="entMathLiteracy"]', String(v.entMathLiteracy));
  await page.fill('input[name="subject1"]', v.subject1);
  await page.fill('input[name="subject1Score"]', String(v.subject1Score));
  await page.fill('input[name="subject2"]', v.subject2);
  await page.fill('input[name="subject2Score"]', String(v.subject2Score));
  await page.selectOption('select[name="studyForm"]', v.studyForm);
  // Специальность → зависимый список вузов перерисовывается, затем выбираем вуз.
  await page.selectOption('select[name="opGroup"]', v.opGroup);
  await page.selectOption('select[name="universityCode"]', v.universityCode);
  await page.fill('input[name="grade5Count"]', String(v.grade5Count));
  await page.fill('input[name="grade4Count"]', String(v.grade4Count));
  await page.fill('input[name="grade3Count"]', String(v.grade3Count));
  await page.fill('input[name="gpa"]', String(v.gpa));
  // Обязательный подтверждающий документ по баллам ЕНТ.
  await page.setInputFiles('input[name="docEnt"]', FAKE_PDF);
  return v;
}

async function openForm(page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Подать заявку' }).click();
  await expect(page.locator('#application-form')).toBeVisible();
}

test('главная страница загружается', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Гранты Акима области Абай' })).toBeVisible();
  await expect(page.getByText('Прием заявок 2026 открыт')).toBeVisible();
});

test('успешная подача анкеты через форму', async ({ page }) => {
  await openForm(page);
  await fillApplication(page, { iin: validIin(700000001000) });
  // Отметим квоту и достижение — форма должна их корректно отправить.
  await page.check('input[name="quota_q3"]');
  await page.check('input[name="ach_a1"]');
  // Достижение требует подтверждающий документ.
  await page.setInputFiles('input[name="docAch_a1"]', FAKE_PDF);

  await page.getByRole('button', { name: 'Отправить заявку' }).click();

  // Успех: зелёное уведомление и возврат на главную.
  await expect(page.getByText('Заявка успешно принята!')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Гранты Акима области Абай' })).toBeVisible();
});

test('невалидный ИИН показывает ошибку под полем', async ({ page }) => {
  await openForm(page);
  await fillApplication(page, { iin: '123456789012' }); // не проходит контрольную сумму
  await page.getByRole('button', { name: 'Отправить заявку' }).click();

  // Сервер вернёт 400 → под полем iin появится текст ошибки.
  await expect(page.locator('[data-err="iin"]')).not.toBeEmpty();
  await expect(page.locator('#form-banner')).toBeVisible();
});

test('повторная подача с тем же ИИН отклоняется', async ({ page }) => {
  const iin = validIin(700000002000);

  await openForm(page);
  await fillApplication(page, { iin });
  await page.getByRole('button', { name: 'Отправить заявку' }).click();
  await expect(page.getByText('Заявка успешно принята!')).toBeVisible();

  // Вторая подача того же ИИН.
  await openForm(page);
  await fillApplication(page, { iin });
  await page.getByRole('button', { name: 'Отправить заявку' }).click();

  await expect(page.locator('#form-banner')).toContainText(/уже подана/i);
});

test('вход администратора, публикация и просмотр результатов', async ({ page }) => {
  // Подаём заявку-победителя с высоким баллом.
  const iin = validIin(700000003000);
  await openForm(page);
  await fillApplication(page, {
    fullName: 'Победитель Тестовый', iin, totalEnt: '140', gpa: '5', grade5Count: '20'
  });
  await page.getByRole('button', { name: 'Отправить заявку' }).click();
  await expect(page.getByText('Заявка успешно принята!')).toBeVisible();

  // Вход в панель управления.
  await page.getByRole('button', { name: 'Панель управления' }).click();
  await expect(page.getByRole('heading', { name: 'Вход в Панель управления' })).toBeVisible();
  await page.fill('input[name="username"]', 'root');
  await page.fill('input[name="password"]', 'StrongPass123');
  await page.getByRole('button', { name: 'Войти' }).click();

  // Панель загрузилась.
  await expect(page.getByRole('heading', { name: 'Панель управления' })).toBeVisible();

  // Кандидат виден во вкладке «Кандидаты» с сырым ИИН (доступно только админу).
  await page.getByRole('button', { name: /Кандидаты/ }).click();
  await expect(page.getByText(`ИИН: ${iin}`)).toBeVisible();

  // Публикуем результаты.
  await page.getByRole('button', { name: /Ранжировать и опубликовать/ }).click();
  await expect(page.getByText('Списки опубликованы!')).toBeVisible();

  // Переходим на публичные результаты.
  await page.getByRole('button', { name: 'Результаты', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Официальные результаты/ })).toBeVisible();

  // Наш кандидат в таблице; ИИН замаскирован (не показывается целиком).
  const row = page.locator('tr', { hasText: 'Победитель Тестовый' });
  await expect(row).toBeVisible();
  await expect(row).toContainText(/\d{6}••••••/);
  await expect(row).not.toContainText(iin);
});
