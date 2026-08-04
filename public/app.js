'use strict';

// =====================================================================
// Портал грантов — клиентская часть. Все вычисления и хранение данных —
// на сервере; здесь только отображение и отправка форм через API.
// Без inline-обработчиков: используется делегирование событий (строгий CSP).
// =====================================================================

// ---------- Состояние клиента ----------
const S = {
  activeTab: 'home',
  menuOpen: false,
  config: null,            // { quotas, achievements, entSubjects, universities, specialties, schools, resultsPublished }
  notification: '',
  results: { loading: false, data: null, error: '' },
  admin: { me: null, checked: false },
  adminTab: 'settings',
  settings: null,          // { weights, grantCount, isRanked, universities, specialties, schools }
  applications: null,      // { count, totalGrants, applicants }
  admins: null,            // [ { id, username, role, created_at } ]
  refs: null               // рабочая копия справочников для редактирования
};

const BASE_GRADES = [
  { id: 'grade5', l: 'За каждую «5»' },
  { id: 'grade4', l: 'За каждую «4»' },
  { id: 'grade3', l: 'За каждую «3»' },
  { id: 'gpaMultiplier', l: 'Множитель среднего балла' }
];

// ---------- Утилиты ----------
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function icon(name, cls) {
  return '<i data-lucide="' + name + '" class="' + (cls || 'w-5 h-5') + '"></i>';
}

function getCookie(name) {
  const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}

let notifTimer = null;
function notify(msg) {
  S.notification = msg;
  render();
  clearTimeout(notifTimer);
  notifTimer = setTimeout(() => { S.notification = ''; render(); }, 3000);
}

// ---------- API-клиент ----------
async function api(method, url, body) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  if (method !== 'GET') {
    const token = getCookie('csrfToken');
    if (token) opts.headers['X-CSRF-Token'] = token;
  }
  const res = await fetch(url, opts);
  let data = null;
  try { data = await res.json(); } catch (e) { /* пустой ответ */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || ('Ошибка ' + res.status));
    err.status = res.status;
    err.data = data || {};
    throw err;
  }
  return data;
}

// Отправка multipart-формы (с файлами).
async function apiForm(url, formData) {
  const headers = {};
  const token = getCookie('csrfToken');
  if (token) headers['X-CSRF-Token'] = token;
  const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers, body: formData });
  let data = null;
  try { data = await res.json(); } catch (e) { /* пусто */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || ('Ошибка ' + res.status));
    err.status = res.status;
    err.data = data || {};
    throw err;
  }
  return data;
}

// ---------- Загрузчики данных ----------
async function loadResults() {
  S.results = { loading: true, data: null, error: '' };
  render();
  try {
    S.results.data = await api('GET', '/api/public/results');
  } catch (e) {
    if (e.status === 403) S.results.data = { published: false };
    else S.results.error = e.message;
  }
  S.results.loading = false;
  render();
}

async function ensureAdminLoaded() {
  if (!S.admin.checked) {
    try { S.admin.me = await api('GET', '/api/admin/me'); }
    catch (e) { S.admin.me = null; }
    S.admin.checked = true;
  }
  if (S.admin.me) await loadAdminData();
  render();
}

async function loadAdminData() {
  try {
    const tasks = [
      api('GET', '/api/admin/settings').then(d => { S.settings = d; }),
      api('GET', '/api/admin/applications').then(d => { S.applications = d; })
    ];
    if (S.admin.me && S.admin.me.role === 'admin') {
      tasks.push(api('GET', '/api/admin/admins').then(d => { S.admins = d.admins; }));
    }
    await Promise.all(tasks);
  } catch (e) {
    notify('Ошибка загрузки данных: ' + e.message);
  }
}

// ---------- Навигация ----------
function setTab(id) {
  S.activeTab = id;
  S.menuOpen = false;
  render();
  if (id === 'results') loadResults();
  else if (id === 'admin') ensureAdminLoaded();
}

// ---------- Представления ----------
function navButton(id, iconName, label, isAdmin) {
  const active = S.activeTab === id;
  let cls = 'flex items-center space-x-2 px-4 py-2 rounded-lg transition-colors duration-200 w-full md:w-auto ';
  if (active) cls += 'bg-[#00AEC7] text-white shadow-md';
  else if (isAdmin) cls += 'text-gray-600 hover:bg-gray-100 border border-gray-200';
  else cls += 'text-gray-700 hover:bg-blue-50';
  return '<button data-action="tab" data-tab="' + id + '" class="' + cls + '">' +
    icon(iconName, 'w-[18px] h-[18px]') + '<span class="font-medium">' + label + '</span></button>';
}

function homeView() {
  const cards = [
    { icon: 'file-text', title: 'Удобная подача', desc: 'Заполните единую форму онлайн без необходимости посещения учреждений.' },
    { icon: 'calculator', title: 'Прозрачный расчет', desc: 'Автоматизированная система подсчета баллов на сервере с учетом всех льгот и достижений.' },
    { icon: 'check-circle', title: 'Честный отбор', desc: 'Открытая публикация результатов ранжирования списков абитуриентов.' }
  ].map(item =>
    '<div class="bg-white p-8 rounded-2xl shadow-sm border border-gray-100 hover:shadow-md transition-shadow">' +
      '<div class="w-14 h-14 bg-blue-50 rounded-xl flex items-center justify-center mb-6 text-[#00AEC7]">' + icon(item.icon, 'w-7 h-7') + '</div>' +
      '<h3 class="text-xl font-bold text-gray-900 mb-3">' + item.title + '</h3>' +
      '<p class="text-gray-600">' + item.desc + '</p></div>').join('');

  return '<div class="space-y-12 animate-fade-in">' +
    '<div class="relative bg-white rounded-3xl overflow-hidden shadow-xl">' +
      '<div class="absolute top-0 right-0 -mr-20 -mt-20 w-96 h-96 rounded-full bg-[#00AEC7] opacity-10 blur-3xl pointer-events-none"></div>' +
      '<div class="absolute bottom-0 left-0 -ml-20 -mb-20 w-80 h-80 rounded-full bg-[#FDB913] opacity-10 blur-3xl pointer-events-none"></div>' +
      '<div class="relative px-8 py-16 sm:px-16 sm:py-24 text-center sm:text-left flex flex-col sm:flex-row items-center justify-between">' +
        '<div class="max-w-2xl">' +
          '<div class="inline-block px-4 py-1.5 rounded-full bg-blue-50 text-[#00AEC7] font-semibold text-sm mb-6 border border-blue-100">Прием заявок 2026 открыт</div>' +
          '<h1 class="text-4xl sm:text-5xl font-extrabold text-gray-900 tracking-tight mb-6">Гранты Акима <br class="hidden sm:block" /><span class="text-[#00AEC7]">области Абай</span></h1>' +
          '<p class="text-lg text-gray-600 mb-10 leading-relaxed">Единый портал для сбора заявок абитуриентов, претендующих на получение образовательного гранта за счет средств местного бюджета. Поддерживаем таланты нашего региона.</p>' +
          '<button data-action="tab" data-tab="form" class="w-full sm:w-auto inline-flex justify-center items-center px-8 py-4 bg-[#00AEC7] hover:bg-[#0096ab] text-white text-lg font-bold rounded-xl shadow-lg hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1">Заполнить анкету ' + icon('chevron-right', 'w-5 h-5 ml-2') + '</button>' +
        '</div>' +
        '<div class="hidden lg:flex w-72 h-72 bg-gradient-to-tr from-[#00AEC7] to-[#FDB913] rounded-3xl shadow-2xl items-center justify-center transform rotate-3 hover:rotate-0 transition-transform duration-500 text-white">' + icon('trophy', 'w-[120px] h-[120px]') + '</div>' +
      '</div></div>' +
    '<div class="grid grid-cols-1 md:grid-cols-3 gap-8">' + cards + '</div></div>';
}

function field(label, name, type, required, placeholder, step) {
  return '<div class="flex flex-col">' +
    '<label class="text-sm font-medium text-gray-700 mb-2">' + esc(label) +
      (required ? ' <span class="text-red-500">*</span>' : '') + '</label>' +
    '<input type="' + type + '" name="' + name + '"' + (required ? ' required' : '') +
      (step ? ' step="' + step + '"' : '') + ' placeholder="' + esc(placeholder || '') + '"' +
      ' class="px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-[#00AEC7] focus:border-transparent outline-none transition-all bg-gray-50 focus:bg-white" />' +
    '<p data-err="' + name + '" class="text-red-500 text-xs mt-1"></p></div>';
}

function selectField(label, name, optionsHtml, required, extraAttr) {
  return '<div class="flex flex-col">' +
    '<label class="text-sm font-medium text-gray-700 mb-2">' + esc(label) +
      (required ? ' <span class="text-red-500">*</span>' : '') + '</label>' +
    '<select name="' + name + '"' + (required ? ' required' : '') + (extraAttr || '') +
      ' class="px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-[#00AEC7] outline-none bg-gray-50 focus:bg-white">' + optionsHtml + '</select>' +
    '<p data-err="' + name + '" class="text-red-500 text-xs mt-1"></p></div>';
}

// Поле загрузки подтверждающего документа.
function fileField(label, name, required, hint) {
  return '<div class="flex flex-col">' +
    '<label class="text-sm font-medium text-gray-700 mb-2">' + esc(label) +
      (required ? ' <span class="text-red-500">*</span>' : '') + '</label>' +
    '<input type="file" name="' + name + '" accept=".pdf,.jpg,.jpeg,.png"' +
      ' class="text-sm text-gray-600 file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:bg-blue-50 file:text-[#00AEC7] file:font-medium hover:file:bg-blue-100 cursor-pointer" />' +
    (hint ? '<p class="text-xs text-gray-400 mt-1">' + esc(hint) + '</p>' : '') +
    '<p data-err="' + name + '" class="text-red-500 text-xs mt-1"></p></div>';
}

function section(title, inner) {
  return '<div class="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-gray-200 mb-8">' +
    '<h3 class="text-xl font-bold text-gray-900 mb-6 border-b pb-4 flex items-center">' +
      '<span class="w-2 h-6 bg-[#00AEC7] rounded-full mr-3"></span>' + title + '</h3>' +
    '<div class="grid grid-cols-1 md:grid-cols-2 gap-6">' + inner + '</div></div>';
}

function schoolOptions() {
  const list = (S.config && S.config.schools) || [];
  return '<option value="">— выберите школу —</option>' +
    list.map(s => '<option value="' + esc(s) + '">' + esc(s) + '</option>').join('') +
    '<option value="__other__">Другое (указать вручную)</option>';
}

function specialtyOptions() {
  const list = (S.config && S.config.specialties) || [];
  return '<option value="">— выберите специальность —</option>' +
    list.map(s => '<option value="' + esc(s.code) + '">' + esc(s.code) + ' — ' + esc(s.name) + '</option>').join('');
}

function formView() {
  if (!S.config) return '<div class="text-center text-gray-400 py-20">Загрузка…</div>';

  const quotasHtml = S.config.quotas.map(q =>
    '<label class="flex items-start cursor-pointer group">' +
      '<div class="flex items-center h-5"><input type="checkbox" name="quota_' + q.id + '" class="w-5 h-5 text-[#00AEC7] border-gray-300 rounded focus:ring-[#00AEC7]" /></div>' +
      '<div class="ml-3 text-sm"><span class="text-gray-700 group-hover:text-gray-900 transition-colors">' + esc(q.label) + '</span></div></label>').join('');

  // Достижения: чекбокс + загрузка подтверждающего документа для каждого пункта.
  const achHtml = S.config.achievements.map(a =>
    '<div class="border border-gray-200 rounded-xl p-4">' +
      '<label class="flex items-start cursor-pointer group mb-3">' +
        '<div class="flex items-center h-5"><input type="checkbox" name="ach_' + a.id + '" class="w-5 h-5 text-[#FDB913] border-gray-300 rounded focus:ring-[#FDB913]" /></div>' +
        '<div class="ml-3 text-sm font-medium"><span class="text-gray-800">' + esc(a.label) + '</span></div></label>' +
      fileField('Подтверждающий документ', 'docAch_' + a.id, false, 'Прикрепите, если отметили пункт') +
    '</div>').join('');

  const entSubjectFields = (S.config.entSubjects || []).map(s =>
    field(s.label + ' (балл)', s.id, 'number', true, '')).join('');

  return '<div class="max-w-4xl mx-auto animate-fade-in">' +
    '<div class="mb-8 text-center"><h2 class="text-3xl font-bold text-gray-900 mb-3">Анкета претендента</h2>' +
      '<p class="text-gray-600">Пожалуйста, внимательно заполните все поля. Достоверность данных проверяется.</p></div>' +
    '<form id="application-form" data-form="application" novalidate>' +
      '<div id="form-banner" class="hidden mb-6 p-4 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm"></div>' +

      section('Личные данные',
        field('ФИО', 'fullName', 'text', true, 'Иванов Иван Иванович') +
        field('ИИН', 'iin', 'text', true, '012345678901') +
        field('Контактный телефон', 'phone', 'tel', true, '+7 (700) 000-00-00') +
        field('Населенный пункт / Регион', 'region', 'text', true, 'г. Семей') +
        selectField('Школа окончания', 'school', schoolOptions(), true) +
        '<div class="flex flex-col hidden" data-other-school>' +
          '<label class="text-sm font-medium text-gray-700 mb-2">Укажите школу вручную <span class="text-red-500">*</span></label>' +
          '<input type="text" name="schoolOther" placeholder="Название школы" class="px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-[#00AEC7] outline-none bg-gray-50 focus:bg-white" /></div>') +

      section('Сведения об образовании и ЕНТ',
        '<div class="md:col-span-2">' + field('Количество баллов ЕНТ, КТ (всего)', 'totalEnt', 'number', true, '') + '</div>' +
        '<div class="md:col-span-2"><p class="text-sm font-semibold text-gray-600 mb-1">Баллы по обязательным предметам ЕНТ</p></div>' +
        entSubjectFields +
        '<div class="md:col-span-2"><p class="text-sm font-semibold text-gray-600 mb-1 mt-2">Профильные предметы (на выбор)</p></div>' +
        field('1 профильный предмет', 'subject1', 'text', true, '') +
        field('Балл 1 профильного предмета', 'subject1Score', 'number', true, '') +
        field('2 профильный предмет', 'subject2', 'text', true, '') +
        field('Балл 2 профильного предмета', 'subject2Score', 'number', true, '') +
        '<div class="md:col-span-2">' + fileField('Подтверждающий документ (баллы ЕНТ)', 'docEnt', true, 'Скан/фото сертификата ЕНТ (PDF, JPG, PNG до 5 МБ)') + '</div>' +
        field('Балл творческого экзамена', 'creativeExam', 'number', false, 'Оставьте пустым, если не сдавали') +
        fileField('Подтверждающий документ (творческий экзамен)', 'docCreative', false, 'Обязателен, если указан балл творческого экзамена') +
        '<div class="flex flex-col"><label class="text-sm font-medium text-gray-700 mb-2">Форма обучения</label>' +
          '<select name="studyForm" class="px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-[#00AEC7] outline-none bg-gray-50 focus:bg-white">' +
            '<option value="полная">Полная</option><option value="сокращенная">Сокращенная</option></select>' +
          '<p data-err="studyForm" class="text-red-500 text-xs mt-1"></p></div>' +
        selectField('Специальность (группа ОП)', 'opGroup', specialtyOptions(), true) +
        selectField('Университет', 'universityCode', '<option value="">— сначала выберите специальность —</option>', true)) +

      section('Оценки в аттестате',
        field("Количество оценок «5»", 'grade5Count', 'number', true, '') +
        field("Количество оценок «4»", 'grade4Count', 'number', true, '') +
        field("Количество оценок «3»", 'grade3Count', 'number', true, '') +
        field('Средний балл аттестата', 'gpa', 'number', true, 'Например: 4.8', '0.01')) +

      '<div class="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-gray-200 mb-8">' +
        '<h3 class="text-xl font-bold text-gray-900 mb-6 border-b pb-4">Достижения</h3>' +
        '<div class="grid grid-cols-1 md:grid-cols-2 gap-4">' + achHtml + '</div></div>' +

      '<div class="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-gray-200 mb-8">' +
        '<h3 class="text-xl font-bold text-gray-900 mb-6 border-b pb-4">Квоты</h3>' +
        '<div class="space-y-4">' + quotasHtml + '</div></div>' +

      '<div class="flex justify-end pt-4 pb-12">' +
        '<button type="submit" class="flex items-center px-8 py-4 bg-[#00AEC7] hover:bg-[#0096ab] text-white text-lg font-bold rounded-xl shadow-lg transition-all transform hover:-translate-y-1">' +
          icon('save', 'w-5 h-5 mr-2') + 'Отправить заявку</button></div>' +
    '</form></div>';
}

function resultsView() {
  if (S.results.loading) return '<div class="text-center text-gray-400 py-20">Загрузка результатов…</div>';
  if (S.results.error) return '<div class="text-center text-red-500 py-20">' + esc(S.results.error) + '</div>';

  const data = S.results.data;
  if (!data || !data.published) {
    return '<div class="flex flex-col items-center justify-center py-20 animate-fade-in text-center">' +
      '<div class="w-20 h-20 bg-gray-100 rounded-full flex items-center justify-center mb-6 text-gray-400">' + icon('shield-alert', 'w-10 h-10') + '</div>' +
      '<h2 class="text-3xl font-bold text-gray-900 mb-4">Результаты еще не опубликованы</h2>' +
      '<p class="text-gray-500 max-w-md">Комиссия еще проводит проверку и ранжирование списков. Пожалуйста, зайдите позже.</p></div>';
  }

  let body;
  if (!data.applicants.length) {
    body = '<tr><td colspan="5" class="px-6 py-12 text-center text-gray-500">Список кандидатов пуст</td></tr>';
  } else {
    let lastGroup = null;
    body = data.applicants.map(app => {
      const groupKey = app.specialtyCode + '|' + app.universityCode;
      let head = '';
      if (groupKey !== lastGroup) {
        lastGroup = groupKey;
        head = '<tr class="bg-[#00AEC7]/10"><td colspan="5" class="px-6 py-3 font-bold text-[#0089a1]">' +
          esc(app.specialtyName) + ' · ' + esc(app.universityName) +
          ' <span class="text-sm font-medium text-gray-500">(грантов: ' + app.grantsInGroup + ')</span></td></tr>';
      }
      const status = app.isWinner
        ? '<span class="inline-flex items-center px-4 py-1.5 rounded-full text-sm font-bold bg-green-100 text-green-800 border border-green-200">' + icon('trophy', 'w-4 h-4 mr-1.5') + 'Обладатель гранта</span>'
        : '<span class="inline-flex px-4 py-1.5 rounded-full text-sm font-medium bg-gray-100 text-gray-600 border border-gray-200">Резерв</span>';
      return head + '<tr class="' + (app.isWinner ? 'bg-green-50 hover:bg-green-100' : 'hover:bg-gray-50') + '">' +
        '<td class="px-6 py-4 whitespace-nowrap font-medium text-gray-500">' + app.rank + '</td>' +
        '<td class="px-6 py-4"><div class="font-bold text-gray-900">' + esc(app.fullName) + '</div><div class="text-xs text-gray-500">' + esc(app.iinMasked) + '</div></td>' +
        '<td class="px-6 py-4"><div class="text-xs text-gray-600">' + esc(app.specialtyName) + '</div><div class="text-xs text-gray-400">' + esc(app.universityName) + '</div></td>' +
        '<td class="px-6 py-4 whitespace-nowrap"><span class="font-bold text-lg text-gray-800">' + app.score.toFixed(1) + '</span></td>' +
        '<td class="px-6 py-4 whitespace-nowrap text-center">' + status + '</td></tr>';
    }).join('');
  }

  return '<div class="animate-fade-in max-w-6xl mx-auto">' +
    '<div class="mb-8 text-center"><h2 class="text-3xl font-bold text-gray-900 mb-3">Официальные результаты отбора</h2>' +
      '<p class="text-gray-600">Ранжирование по специальностям и вузам. Всего грантов: ' + (data.totalGrants || 0) + '</p></div>' +
    '<div class="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden"><div class="overflow-x-auto">' +
      '<table class="min-w-full divide-y divide-gray-200"><thead class="bg-[#00AEC7] text-white"><tr>' +
        '<th class="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider">№</th>' +
        '<th class="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider">ФИО / ИИН</th>' +
        '<th class="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider">Специальность / Вуз</th>' +
        '<th class="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider">Итоговый балл</th>' +
        '<th class="px-6 py-4 text-center text-xs font-bold uppercase tracking-wider">Статус</th>' +
      '</tr></thead><tbody class="bg-white divide-y divide-gray-200">' + body + '</tbody></table>' +
    '</div></div></div>';
}

function loginView() {
  return '<div class="flex items-center justify-center py-20 animate-fade-in">' +
    '<div class="bg-white p-8 rounded-2xl shadow-lg border border-gray-100 w-full max-w-md">' +
      '<div class="w-16 h-16 bg-blue-50 rounded-full flex items-center justify-center mx-auto mb-6 text-[#00AEC7]">' + icon('lock', 'w-8 h-8') + '</div>' +
      '<h2 class="text-2xl font-bold text-center text-gray-900 mb-2">Вход в Панель управления</h2>' +
      '<p class="text-center text-gray-500 mb-8">Доступ только для уполномоченных сотрудников</p>' +
      '<form data-form="login" class="space-y-5" novalidate>' +
        '<div><label class="block text-sm font-medium text-gray-700 mb-2">Логин</label>' +
          '<input name="username" autocomplete="username" required class="w-full px-4 py-3 border border-gray-300 rounded-xl focus:ring-2 focus:ring-[#00AEC7] outline-none transition-all" /></div>' +
        '<div><label class="block text-sm font-medium text-gray-700 mb-2">Пароль</label>' +
          '<input name="password" type="password" autocomplete="current-password" required class="w-full px-4 py-3 border border-gray-300 rounded-xl focus:ring-2 focus:ring-[#00AEC7] outline-none transition-all" /></div>' +
        '<p id="login-error" class="text-red-500 text-sm"></p>' +
        '<button type="submit" class="w-full flex justify-center items-center px-6 py-3 bg-[#00AEC7] hover:bg-[#0096ab] text-white font-bold rounded-xl shadow-md transition-all">Войти</button>' +
      '</form></div></div>';
}

// ---------- Админ: настройки отбора ----------
function settingsContent(isFull, s, ro) {
  const baseRows = BASE_GRADES.map(item =>
    '<div class="flex items-center justify-between"><span class="text-sm text-gray-700">' + item.l + '</span>' +
      '<input type="number" data-weight="' + item.id + '" value="' + (s.weights[item.id] != null ? s.weights[item.id] : 0) + '"' + ro + ' class="w-20 px-2 py-1 border border-gray-300 rounded text-center outline-none focus:border-[#00AEC7] disabled:bg-gray-100" /></div>').join('');

  const wInput = (id, value) =>
    '<input type="number" data-weight="' + id + '" value="' + (value != null ? value : 0) + '"' + ro + ' class="w-full px-3 py-1 border border-gray-300 rounded outline-none focus:border-[#00AEC7] text-sm font-medium disabled:bg-gray-100" />';

  const quotaRows = (S.config ? S.config.quotas : []).map(q =>
    '<div class="flex flex-col border-b border-gray-100 pb-2"><span class="text-xs text-gray-500 mb-1 leading-tight">' + esc(q.label) + '</span>' + wInput(q.id, s.weights[q.id]) + '</div>').join('');
  const achRows = (S.config ? S.config.achievements : []).map(a =>
    '<div class="flex flex-col border-b border-gray-100 pb-2"><span class="text-xs text-gray-500 mb-1 leading-tight">' + esc(a.label) + '</span>' + wInput(a.id, s.weights[a.id]) + '</div>').join('');

  return '<div class="grid grid-cols-1 lg:grid-cols-3 gap-8">' +
    '<div class="lg:col-span-1 space-y-8">' +
      '<div class="bg-white p-6 rounded-2xl shadow-sm border border-gray-200">' +
        '<h3 class="text-lg font-bold text-gray-900 mb-2 flex items-center text-[#00AEC7]">' + icon('shield-alert', 'w-5 h-5') + '<span class="ml-2 text-gray-900">Количество грантов</span></h3>' +
        '<p class="text-sm text-gray-500">Количество грантов задаётся отдельно для каждого вуза внутри специальности во вкладке «Справочники». Обладатели определяются ранжированием внутри пары «специальность + вуз».</p></div>' +
      '<div class="bg-white p-6 rounded-2xl shadow-sm border border-gray-200">' +
        '<h3 class="text-lg font-bold text-gray-900 mb-4">Ценность оценок (баллы)</h3><div class="space-y-4">' + baseRows + '</div></div>' +
    '</div>' +
    '<div class="lg:col-span-2 bg-white p-6 rounded-2xl shadow-sm border border-gray-200">' +
      '<h3 class="text-lg font-bold text-gray-900 mb-6">Стоимость критериев (доп. баллы к ЕНТ)</h3>' +
      '<div class="mb-8"><h4 class="font-semibold text-gray-700 bg-gray-50 py-2 px-4 rounded mb-4">Социальные квоты</h4>' +
        '<div class="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3 px-4">' + quotaRows + '</div></div>' +
      '<div><h4 class="font-semibold text-gray-700 bg-gray-50 py-2 px-4 rounded mb-4">Достижения</h4>' +
        '<div class="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3 px-4">' + achRows + '</div></div>' +
    '</div></div>' +
    (isFull ? '' : '<p class="text-sm text-gray-400 mt-4">Режим наблюдателя: изменение настроек недоступно.</p>');
}

// ---------- Админ: справочники (вузы, специальности, школы) ----------
function refsContent(isFull) {
  if (!isFull) return '<p class="text-gray-500">Режим наблюдателя: редактирование справочников недоступно.</p>';
  if (!S.refs) S.refs = cloneRefs(S.settings);
  const r = S.refs;

  // --- Университеты ---
  const uniRows = r.universities.map((u, i) =>
    '<div class="grid grid-cols-12 gap-2 items-start mb-2">' +
      '<input data-uni-idx="' + i + '" data-uni-field="code" value="' + esc(u.code) + '" placeholder="Код" class="col-span-2 px-2 py-2 border border-gray-300 rounded text-sm outline-none focus:border-[#00AEC7]" />' +
      '<input data-uni-idx="' + i + '" data-uni-field="short" value="' + esc(u.short || '') + '" placeholder="Сокр. название" class="col-span-3 px-2 py-2 border border-gray-300 rounded text-sm outline-none focus:border-[#00AEC7]" />' +
      '<input data-uni-idx="' + i + '" data-uni-field="name" value="' + esc(u.name || '') + '" placeholder="Полное название" class="col-span-6 px-2 py-2 border border-gray-300 rounded text-sm outline-none focus:border-[#00AEC7]" />' +
      '<button data-action="ref-uni-del" data-idx="' + i + '" class="col-span-1 text-red-600 hover:text-red-800 py-2" title="Удалить">' + icon('trash-2', 'w-4 h-4') + '</button>' +
    '</div>').join('');

  const uniCard = '<div class="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 mb-8">' +
    '<div class="flex items-center justify-between mb-4"><h3 class="text-lg font-bold text-gray-900">Университеты</h3>' +
      '<div class="flex gap-2">' +
        '<button data-action="ref-uni-add" class="px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 rounded-lg font-medium">+ Вуз</button>' +
        '<button data-action="ref-uni-save" class="px-3 py-1.5 text-sm bg-[#00AEC7] hover:bg-[#0096ab] text-white rounded-lg font-medium">Сохранить</button>' +
      '</div></div>' +
    '<div class="text-xs text-gray-400 grid grid-cols-12 gap-2 mb-1 px-1"><span class="col-span-2">Код</span><span class="col-span-3">Сокращённо</span><span class="col-span-6">Полное название</span><span class="col-span-1"></span></div>' +
    (uniRows || '<p class="text-sm text-gray-400">Нет вузов</p>') + '</div>';

  // --- Специальности ---
  const uniOptionsFor = (selected) => r.universities.map(u =>
    '<option value="' + esc(u.code) + '"' + (String(u.code) === String(selected) ? ' selected' : '') + '>' + esc(u.code) + ' — ' + esc(u.short || u.name) + '</option>').join('');

  const spCards = r.specialties.map((sp, si) => {
    const uniList = (sp.universities || []).map((u, ui) =>
      '<div class="flex gap-2 items-center mb-2">' +
        '<select data-sp-idx="' + si + '" data-sp-uni-idx="' + ui + '" data-sp-field="code" class="flex-1 px-2 py-2 border border-gray-300 rounded text-sm outline-none focus:border-[#00AEC7]">' + uniOptionsFor(u.code) + '</select>' +
        '<input data-sp-idx="' + si + '" data-sp-uni-idx="' + ui + '" data-sp-field="grants" type="number" min="0" value="' + (u.grants != null ? u.grants : 0) + '" title="Грантов" class="w-24 px-2 py-2 border border-gray-300 rounded text-sm outline-none focus:border-[#00AEC7]" />' +
        '<button data-action="ref-sp-uni-del" data-sp="' + si + '" data-idx="' + ui + '" class="text-red-600 hover:text-red-800" title="Убрать вуз">' + icon('x', 'w-4 h-4') + '</button>' +
      '</div>').join('');

    return '<div class="border border-gray-200 rounded-xl p-4 mb-4">' +
      '<div class="grid grid-cols-12 gap-2 mb-3">' +
        '<input data-sp-idx="' + si + '" data-sp-head="code" value="' + esc(sp.code) + '" placeholder="Код" class="col-span-3 px-2 py-2 border border-gray-300 rounded text-sm outline-none focus:border-[#00AEC7]" />' +
        '<input data-sp-idx="' + si + '" data-sp-head="name" value="' + esc(sp.name) + '" placeholder="Название специальности" class="col-span-8 px-2 py-2 border border-gray-300 rounded text-sm outline-none focus:border-[#00AEC7]" />' +
        '<button data-action="ref-sp-del" data-idx="' + si + '" class="col-span-1 text-red-600 hover:text-red-800" title="Удалить специальность">' + icon('trash-2', 'w-4 h-4') + '</button>' +
      '</div>' +
      '<p class="text-xs text-gray-500 mb-2">Вузы и количество грантов:</p>' +
      uniList +
      '<button data-action="ref-sp-uni-add" data-sp="' + si + '" class="mt-1 px-3 py-1 text-xs bg-gray-100 hover:bg-gray-200 rounded font-medium">+ Прикрепить вуз</button>' +
    '</div>';
  }).join('');

  const spCard = '<div class="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 mb-8">' +
    '<div class="flex items-center justify-between mb-4"><h3 class="text-lg font-bold text-gray-900">Специальности</h3>' +
      '<div class="flex gap-2">' +
        '<button data-action="ref-sp-add" class="px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 rounded-lg font-medium">+ Специальность</button>' +
        '<button data-action="ref-sp-save" class="px-3 py-1.5 text-sm bg-[#00AEC7] hover:bg-[#0096ab] text-white rounded-lg font-medium">Сохранить</button>' +
      '</div></div>' +
    (spCards || '<p class="text-sm text-gray-400">Нет специальностей</p>') + '</div>';

  // --- Школы ---
  const schoolsText = (r.schools || []).join('\n');
  const schCard = '<div class="bg-white p-6 rounded-2xl shadow-sm border border-gray-200 mb-8">' +
    '<div class="flex items-center justify-between mb-4"><h3 class="text-lg font-bold text-gray-900">Школы (по одной в строке)</h3>' +
      '<button data-action="ref-sch-save" class="px-3 py-1.5 text-sm bg-[#00AEC7] hover:bg-[#0096ab] text-white rounded-lg font-medium">Сохранить</button></div>' +
    '<textarea data-schools rows="12" class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm outline-none focus:border-[#00AEC7] font-mono">' + esc(schoolsText) + '</textarea>' +
    '<p class="text-xs text-gray-400 mt-1">Всего: ' + (r.schools || []).length + '</p></div>';

  return uniCard + spCard + schCard;
}

// ---------- Админ: кандидаты ----------
function candidatesContent() {
  const apps = S.applications ? S.applications.applicants : [];
  let rows;
  if (!S.applications) rows = '<tr><td colspan="6" class="px-6 py-12 text-center text-gray-400">Загрузка…</td></tr>';
  else if (!apps.length) rows = '<tr><td colspan="6" class="px-6 py-12 text-center text-gray-500">Нет поданных заявок</td></tr>';
  else {
    let lastGroup = null;
    rows = apps.map(app => {
      const groupKey = app.opGroup + '|' + app.universityCode;
      let head = '';
      if (groupKey !== lastGroup) {
        lastGroup = groupKey;
        head = '<tr class="bg-gray-100"><td colspan="6" class="px-6 py-3 font-bold text-gray-700">' +
          esc(app.specialtyName) + ' · ' + esc(app.universityName) +
          ' <span class="text-sm font-medium text-gray-500">(грантов: ' + app.grantsInGroup + ')</span></td></tr>';
      }
      const docs = (app.docs || []).map(d =>
        '<a href="/api/admin/applications/' + app.id + '/doc/' + esc(d.field) + '" target="_blank" rel="noopener" class="inline-flex items-center text-xs text-[#00AEC7] hover:underline mr-2">' +
          icon('file-down', 'w-3.5 h-3.5 mr-0.5') + esc(d.label) + '</a>').join('') || '<span class="text-xs text-gray-400">—</span>';
      const status = app.isWinner
        ? '<span class="px-2 py-1 inline-flex text-xs font-bold rounded-full bg-green-100 text-green-800">Грант</span>'
        : '<span class="px-2 py-1 inline-flex text-xs font-medium rounded-full bg-gray-100 text-gray-600">Резерв</span>';
      return head + '<tr class="hover:bg-gray-50 ' + (app.isWinner ? 'bg-green-50' : '') + '">' +
        '<td class="px-6 py-4 text-gray-500 font-medium">' + app.rank + '</td>' +
        '<td class="px-6 py-4"><div class="font-medium text-gray-900">' + esc(app.fullName) + '</div>' +
          '<div class="text-xs text-gray-500">ИИН: ' + esc(app.iin) + '</div>' +
          '<div class="text-xs text-gray-500">' + esc(app.phone) + ' · ' + esc(app.region) + '</div>' +
          '<div class="text-xs text-gray-400">' + esc(app.school) + '</div></td>' +
        '<td class="px-6 py-4 whitespace-nowrap text-sm text-gray-900">' + app.totalEnt +
          '<div class="text-xs text-gray-400">творч.: ' + (app.creativeExam || 0) + '</div></td>' +
        '<td class="px-6 py-4">' + docs + '</td>' +
        '<td class="px-6 py-4 whitespace-nowrap"><span class="px-3 py-1 inline-flex text-sm font-bold rounded-full bg-blue-100 text-blue-800">' + app.score.toFixed(1) + '</span></td>' +
        '<td class="px-6 py-4 whitespace-nowrap">' + status + '</td></tr>';
    }).join('');
  }

  return '<div class="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden"><div class="overflow-x-auto">' +
    '<table class="min-w-full divide-y divide-gray-200"><thead class="bg-gray-50"><tr>' +
      '<th class="px-6 py-4 text-left text-xs font-medium text-gray-500 uppercase">№</th>' +
      '<th class="px-6 py-4 text-left text-xs font-medium text-gray-500 uppercase">Кандидат</th>' +
      '<th class="px-6 py-4 text-left text-xs font-medium text-gray-500 uppercase">ЕНТ</th>' +
      '<th class="px-6 py-4 text-left text-xs font-medium text-gray-500 uppercase">Документы</th>' +
      '<th class="px-6 py-4 text-left text-xs font-medium text-gray-500 uppercase">Балл</th>' +
      '<th class="px-6 py-4 text-left text-xs font-medium text-gray-500 uppercase">Статус</th>' +
    '</tr></thead><tbody class="bg-white divide-y divide-gray-200">' + rows + '</tbody></table></div></div>';
}

// ---------- Админ: администраторы ----------
function adminsContent() {
  const list = (S.admins || []).map(a =>
    '<tr class="hover:bg-gray-50"><td class="px-6 py-4 font-medium text-gray-900">' + esc(a.username) + '</td>' +
      '<td class="px-6 py-4 text-sm">' + (a.role === 'admin' ? 'Администратор' : 'Наблюдатель') + '</td>' +
      '<td class="px-6 py-4 text-right">' +
        (a.id === S.admin.me.id ? '<span class="text-xs text-gray-400">вы</span>'
          : '<button data-action="del-admin" data-id="' + a.id + '" class="text-red-600 hover:text-red-800 text-sm font-medium">Удалить</button>') +
      '</td></tr>').join('');

  return '<div class="grid grid-cols-1 lg:grid-cols-3 gap-8">' +
    '<div class="lg:col-span-2 bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">' +
      '<table class="min-w-full divide-y divide-gray-200"><thead class="bg-gray-50"><tr>' +
        '<th class="px-6 py-4 text-left text-xs font-medium text-gray-500 uppercase">Логин</th>' +
        '<th class="px-6 py-4 text-left text-xs font-medium text-gray-500 uppercase">Роль</th>' +
        '<th class="px-6 py-4"></th></tr></thead><tbody class="divide-y divide-gray-200">' + list + '</tbody></table></div>' +
    '<div class="bg-white p-6 rounded-2xl shadow-sm border border-gray-200">' +
      '<h3 class="text-lg font-bold text-gray-900 mb-4">Добавить администратора</h3>' +
      '<form data-form="create-admin" class="space-y-4" novalidate>' +
        '<div><label class="block text-sm font-medium text-gray-700 mb-1">Логин</label>' +
          '<input name="username" required class="w-full px-3 py-2 border border-gray-300 rounded-lg outline-none focus:border-[#00AEC7]" />' +
          '<p data-err="username" class="text-red-500 text-xs mt-1"></p></div>' +
        '<div><label class="block text-sm font-medium text-gray-700 mb-1">Пароль (мин. 10 символов)</label>' +
          '<input name="password" type="password" required class="w-full px-3 py-2 border border-gray-300 rounded-lg outline-none focus:border-[#00AEC7]" />' +
          '<p data-err="password" class="text-red-500 text-xs mt-1"></p></div>' +
        '<div><label class="block text-sm font-medium text-gray-700 mb-1">Роль</label>' +
          '<select name="role" class="w-full px-3 py-2 border border-gray-300 rounded-lg outline-none focus:border-[#00AEC7]">' +
            '<option value="viewer">Наблюдатель (только просмотр)</option><option value="admin">Администратор (полный доступ)</option></select></div>' +
        '<p id="admin-form-banner" class="text-red-500 text-sm"></p>' +
        '<button type="submit" class="w-full px-4 py-2 bg-[#00AEC7] hover:bg-[#0096ab] text-white font-bold rounded-lg">Создать</button>' +
      '</form></div></div>';
}

function adminPanel() {
  const isFull = S.admin.me && S.admin.me.role === 'admin';
  const s = S.settings || { weights: {}, grantCount: 0, isRanked: false };
  const ro = isFull ? '' : ' disabled';

  const rankBtn = isFull
    ? (s.isRanked
      ? '<button data-action="unpublish" class="flex items-center px-6 py-2.5 rounded-lg font-bold shadow-md bg-red-50 hover:bg-red-100 text-red-600 border border-red-200">Скрыть результаты</button>'
      : '<button data-action="publish" class="flex items-center px-6 py-2.5 rounded-lg font-bold shadow-md bg-green-600 hover:bg-green-700 text-white">Ранжировать и опубликовать</button>')
    : '';

  const header = '<div class="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 bg-white p-6 rounded-2xl shadow-sm border border-gray-200">' +
    '<div><h2 class="text-2xl font-bold text-gray-900">Панель управления</h2>' +
      '<p class="text-gray-500 mt-1">' + esc(S.admin.me.username) + ' · роль: ' + (isFull ? 'администратор' : 'наблюдатель') + '</p></div>' +
    '<div class="mt-4 md:mt-0 flex flex-wrap items-center gap-3">' + rankBtn +
      '<button data-action="logout" class="flex items-center px-4 py-2.5 rounded-lg font-medium bg-gray-100 hover:bg-gray-200 text-gray-700 border border-gray-200">' + icon('log-out', 'w-[18px] h-[18px] mr-2') + 'Выйти</button>' +
    '</div></div>';

  const tabBtn = (id, label, badge) =>
    '<button data-action="admin-tab" data-atab="' + id + '" class="px-4 py-2 rounded-lg font-medium flex items-center ' +
      (S.adminTab === id ? 'bg-gray-800 text-white' : 'bg-white text-gray-600 border') + '">' + label +
      (badge != null ? ' <span class="ml-2 bg-gray-200 text-gray-800 px-2 py-0.5 rounded-full text-xs">' + badge + '</span>' : '') + '</button>';

  const tabs = '<div class="flex mb-6 flex-wrap gap-2">' +
    tabBtn('settings', 'Настройки отбора', null) +
    (isFull ? tabBtn('refs', 'Справочники', null) : '') +
    tabBtn('candidates', 'Кандидаты', S.applications ? S.applications.count : '…') +
    (isFull ? tabBtn('admins', 'Администраторы', S.admins ? S.admins.length : '…') : '') +
  '</div>';

  let content = '';
  if (S.adminTab === 'settings') content = settingsContent(isFull, s, ro);
  else if (S.adminTab === 'refs') content = refsContent(isFull);
  else if (S.adminTab === 'candidates') content = candidatesContent();
  else if (S.adminTab === 'admins') content = adminsContent();

  return '<div class="animate-fade-in">' + header + tabs + content + '</div>';
}

function adminView() {
  if (!S.admin.checked) return '<div class="text-center text-gray-400 py-20">Проверка доступа…</div>';
  if (!S.admin.me) return loginView();
  return adminPanel();
}

// ---------- Главный рендер ----------
function render() {
  let main;
  if (S.activeTab === 'form') main = formView();
  else if (S.activeTab === 'results') main = resultsView();
  else if (S.activeTab === 'admin') main = adminView();
  else main = homeView();

  const mobileNav = S.menuOpen
    ? '<div class="md:hidden bg-white border-t p-4 space-y-3 shadow-lg">' +
        navButton('home', 'home', 'Главная', false) +
        navButton('form', 'file-text', 'Подать заявку', false) +
        navButton('results', 'users', 'Результаты', false) +
        '<div class="border-t my-2"></div>' +
        navButton('admin', 'settings', 'Панель управления', true) + '</div>'
    : '';

  const notif = S.notification
    ? '<div class="fixed top-24 right-4 z-50 bg-green-600 text-white px-6 py-3 rounded-lg shadow-xl flex items-center animate-fade-in-down">' +
        icon('check-circle', 'w-5 h-5 mr-2') + esc(S.notification) + '</div>'
    : '';

  document.getElementById('app').innerHTML =
    '<div class="min-h-screen bg-gray-50">' +
      '<header class="bg-white border-b-4 border-[#00AEC7] shadow-sm sticky top-0 z-40">' +
        '<div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8"><div class="flex justify-between items-center h-20">' +
          '<div class="flex items-center space-x-3 cursor-pointer" data-action="tab" data-tab="home">' +
            '<div class="w-12 h-12 bg-gradient-to-br from-[#00AEC7] to-[#0089a1] rounded-full flex items-center justify-center shadow-lg text-[#FDB913]">' + icon('trophy', 'w-6 h-6') + '</div>' +
            '<div><h1 class="text-xl font-bold text-gray-900 leading-tight">Гранты Акима</h1><p class="text-sm text-[#00AEC7] font-medium">области Абай</p></div></div>' +
          '<nav class="hidden md:flex space-x-4">' +
            navButton('home', 'home', 'Главная', false) +
            navButton('form', 'file-text', 'Подать заявку', false) +
            navButton('results', 'users', 'Результаты', false) +
            '<div class="w-px h-8 bg-gray-300 mx-2 self-center"></div>' +
            navButton('admin', 'settings', 'Панель управления', true) + '</nav>' +
          '<div class="md:hidden"><button data-action="menu" class="text-gray-600">' + icon(S.menuOpen ? 'x' : 'menu', 'w-7 h-7') + '</button></div>' +
        '</div></div>' + mobileNav +
      '</header>' + notif +
      '<main class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">' + main + '</main>' +
      '<footer class="bg-gray-900 text-gray-400 py-8 text-center"><p>© 2026 Акимат области Абай. Единый портал грантов.</p></footer>' +
    '</div>';

  if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
}

// ---------- Обработчики (делегирование) ----------
function setFieldErrors(root, errors) {
  root.querySelectorAll('[data-err]').forEach(el => { el.textContent = ''; });
  if (!errors) return;
  for (const [name, msg] of Object.entries(errors)) {
    const el = root.querySelector('[data-err="' + name + '"]');
    if (el) el.textContent = msg;
  }
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-action]');
  if (!t) return;
  const action = t.dataset.action;

  if (action === 'tab') setTab(t.dataset.tab);
  else if (action === 'menu') { S.menuOpen = !S.menuOpen; render(); }
  else if (action === 'admin-tab') { S.adminTab = t.dataset.atab; if (t.dataset.atab === 'refs') S.refs = cloneRefs(S.settings); render(); }
  else if (action === 'publish') doPublish(true);
  else if (action === 'unpublish') doPublish(false);
  else if (action === 'logout') doLogout();
  else if (action === 'del-admin') doDeleteAdmin(Number(t.dataset.id));
  // Справочники
  else if (action === 'ref-uni-add') { readUniFromDom(); S.refs.universities.push({ code: '', short: '', name: '' }); render(); }
  else if (action === 'ref-uni-del') { readUniFromDom(); S.refs.universities.splice(Number(t.dataset.idx), 1); render(); }
  else if (action === 'ref-uni-save') saveUniversities();
  else if (action === 'ref-sp-add') { readSpFromDom(); S.refs.specialties.push({ code: '', name: '', universities: [] }); render(); }
  else if (action === 'ref-sp-del') { readSpFromDom(); S.refs.specialties.splice(Number(t.dataset.idx), 1); render(); }
  else if (action === 'ref-sp-uni-add') { readSpFromDom(); const sp = S.refs.specialties[Number(t.dataset.sp)]; sp.universities = sp.universities || []; sp.universities.push({ code: (S.refs.universities[0] || {}).code || '', grants: 0 }); render(); }
  else if (action === 'ref-sp-uni-del') { readSpFromDom(); S.refs.specialties[Number(t.dataset.sp)].universities.splice(Number(t.dataset.idx), 1); render(); }
  else if (action === 'ref-sp-save') saveSpecialties();
  else if (action === 'ref-sch-save') saveSchools();
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  const kind = form.dataset && form.dataset.form;
  if (!kind) return;
  e.preventDefault();
  if (kind === 'application') submitApplication(form);
  else if (kind === 'login') submitLogin(form);
  else if (kind === 'create-admin') submitCreateAdmin(form);
});

// Обработка изменений в форме и настройках.
let saveTimer = null;
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.matches('[data-weight]')) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSettings, 300);
  } else if (el.name === 'opGroup') {
    repopulateUniversities(el.value);
  } else if (el.name === 'school') {
    toggleOtherSchool(el.value);
  }
});

// Зависимый список вузов при выборе специальности (без полного ре-рендера формы).
function repopulateUniversities(specialtyCode) {
  const sel = document.querySelector('select[name="universityCode"]');
  if (!sel) return;
  const sp = (S.config.specialties || []).find(s => String(s.code) === String(specialtyCode));
  if (!sp) {
    sel.innerHTML = '<option value="">— сначала выберите специальность —</option>';
    return;
  }
  const byCode = new Map((S.config.universities || []).map(u => [String(u.code), u]));
  sel.innerHTML = '<option value="">— выберите университет —</option>' +
    (sp.universities || []).map(u => {
      const info = byCode.get(String(u.code));
      const label = info ? (info.code + ' — ' + (info.short || info.name)) : u.code;
      return '<option value="' + esc(u.code) + '">' + esc(label) + '</option>';
    }).join('');
}

function toggleOtherSchool(value) {
  const box = document.querySelector('[data-other-school]');
  if (!box) return;
  const input = box.querySelector('input[name="schoolOther"]');
  if (value === '__other__') { box.classList.remove('hidden'); if (input) input.required = true; }
  else { box.classList.add('hidden'); if (input) { input.required = false; input.value = ''; } }
}

// ---------- Действия: подача заявки ----------
async function submitApplication(form) {
  setFieldErrors(form, null);
  const banner = document.getElementById('form-banner');
  if (banner) banner.classList.add('hidden');

  const f = form.elements;
  const fd = new FormData();
  const textFields = ['fullName', 'iin', 'phone', 'region', 'totalEnt',
    'entHistory', 'entReadingLiteracy', 'entMathLiteracy',
    'subject1', 'subject1Score', 'subject2', 'subject2Score',
    'studyForm', 'opGroup', 'universityCode', 'creativeExam',
    'grade5Count', 'grade4Count', 'grade3Count', 'gpa'];
  textFields.forEach(n => { if (f[n]) fd.append(n, f[n].value); });

  // Школа (учитываем «Другое»).
  let school = f.school ? f.school.value : '';
  if (school === '__other__') school = f.schoolOther ? f.schoolOther.value : '';
  fd.append('school', school);

  (S.config.quotas || []).forEach(q => { const el = f['quota_' + q.id]; fd.append('quota_' + q.id, el && el.checked ? 'true' : 'false'); });
  (S.config.achievements || []).forEach(a => { const el = f['ach_' + a.id]; fd.append('ach_' + a.id, el && el.checked ? 'true' : 'false'); });

  const fileFields = ['docEnt', 'docCreative'].concat((S.config.achievements || []).map(a => 'docAch_' + a.id));
  fileFields.forEach(n => { const el = f[n]; if (el && el.files && el.files[0]) fd.append(n, el.files[0]); });

  try {
    await apiForm('/api/public/applications', fd);
    notify('Заявка успешно принята!');
    setTab('home');
  } catch (err) {
    if (err.status === 400 && err.data.errors) {
      setFieldErrors(form, err.data.errors);
      if (banner) { banner.textContent = 'Проверьте правильность заполнения полей.'; banner.classList.remove('hidden'); }
    } else if (banner) {
      banner.textContent = err.message;
      banner.classList.remove('hidden');
    }
  }
}

async function submitLogin(form) {
  const errEl = document.getElementById('login-error');
  if (errEl) errEl.textContent = '';
  try {
    const me = await api('POST', '/api/admin/login', {
      username: form.elements.username.value,
      password: form.elements.password.value
    });
    S.admin.me = me;
    S.admin.checked = true;
    await loadAdminData();
    render();
  } catch (err) {
    if (errEl) errEl.textContent = err.message;
  }
}

async function doLogout() {
  try { await api('POST', '/api/admin/logout'); } catch (e) { /* всё равно сбрасываем */ }
  S.admin = { me: null, checked: true };
  S.settings = null; S.applications = null; S.admins = null; S.refs = null;
  notify('Вы вышли из панели управления');
  setTab('home');
}

async function saveSettings() {
  const weights = {};
  document.querySelectorAll('[data-weight]').forEach(el => { weights[el.dataset.weight] = Number(el.value) || 0; });
  const grantCount = S.settings && S.settings.grantCount != null ? S.settings.grantCount : 0;
  try {
    S.settings = await api('PUT', '/api/admin/settings', { weights, grantCount });
    await api('GET', '/api/admin/applications').then(d => { S.applications = d; });
    notify('Настройки сохранены');
  } catch (err) {
    notify('Ошибка сохранения: ' + err.message);
  }
}

async function doPublish(publish) {
  try {
    await api('POST', publish ? '/api/admin/publish' : '/api/admin/unpublish');
    if (S.settings) S.settings.isRanked = publish;
    if (S.config) S.config.resultsPublished = publish;
    notify(publish ? 'Списки опубликованы!' : 'Результаты скрыты');
    render();
  } catch (err) {
    notify('Ошибка: ' + err.message);
  }
}

// ---------- Действия: справочники ----------
function cloneRefs(settings) {
  const s = settings || {};
  return {
    universities: JSON.parse(JSON.stringify(s.universities || [])),
    specialties: JSON.parse(JSON.stringify(s.specialties || [])),
    schools: (s.schools || []).slice()
  };
}

function readUniFromDom() {
  if (!S.refs) return;
  const map = {};
  document.querySelectorAll('[data-uni-idx]').forEach(el => {
    const i = Number(el.dataset.uniIdx);
    map[i] = map[i] || {};
    map[i][el.dataset.uniField] = el.value;
  });
  S.refs.universities = S.refs.universities.map((u, i) => Object.assign({}, u, map[i] || {}));
}

function readSpFromDom() {
  if (!S.refs) return;
  const heads = {};
  document.querySelectorAll('[data-sp-head]').forEach(el => {
    const i = Number(el.dataset.spIdx);
    heads[i] = heads[i] || {};
    heads[i][el.dataset.spHead] = el.value;
  });
  const unis = {};
  document.querySelectorAll('[data-sp-uni-idx]').forEach(el => {
    const si = Number(el.dataset.spIdx);
    const ui = Number(el.dataset.spUniIdx);
    unis[si] = unis[si] || {};
    unis[si][ui] = unis[si][ui] || {};
    unis[si][ui][el.dataset.spField] = el.value;
  });
  S.refs.specialties = S.refs.specialties.map((sp, si) => {
    const merged = Object.assign({}, sp, heads[si] || {});
    if (unis[si]) {
      merged.universities = (sp.universities || []).map((u, ui) => {
        const patch = unis[si][ui] || {};
        return { code: patch.code != null ? patch.code : u.code, grants: patch.grants != null ? Number(patch.grants) || 0 : u.grants };
      });
    }
    return merged;
  });
}

async function saveUniversities() {
  readUniFromDom();
  try {
    const d = await api('PUT', '/api/admin/universities', { universities: S.refs.universities });
    S.settings.universities = d.universities;
    if (S.config) S.config.universities = d.universities;
    S.refs.universities = JSON.parse(JSON.stringify(d.universities));
    notify('Университеты сохранены');
    render();
  } catch (err) { notify('Ошибка: ' + err.message); }
}

async function saveSpecialties() {
  readSpFromDom();
  try {
    const d = await api('PUT', '/api/admin/specialties', { specialties: S.refs.specialties });
    S.settings.specialties = d.specialties;
    if (S.config) S.config.specialties = d.specialties;
    S.refs.specialties = JSON.parse(JSON.stringify(d.specialties));
    await api('GET', '/api/admin/applications').then(x => { S.applications = x; });
    notify('Специальности сохранены');
    render();
  } catch (err) { notify('Ошибка: ' + err.message); }
}

async function saveSchools() {
  const ta = document.querySelector('[data-schools]');
  const schools = ta ? ta.value.split('\n').map(s => s.trim()).filter(Boolean) : [];
  S.refs.schools = schools;
  try {
    const d = await api('PUT', '/api/admin/schools', { schools });
    S.settings.schools = d.schools;
    if (S.config) S.config.schools = d.schools;
    S.refs.schools = d.schools.slice();
    notify('Школы сохранены');
    render();
  } catch (err) { notify('Ошибка: ' + err.message); }
}

async function submitCreateAdmin(form) {
  setFieldErrors(form, null);
  const banner = document.getElementById('admin-form-banner');
  if (banner) banner.textContent = '';
  try {
    await api('POST', '/api/admin/admins', {
      username: form.elements.username.value,
      password: form.elements.password.value,
      role: form.elements.role.value
    });
    const d = await api('GET', '/api/admin/admins');
    S.admins = d.admins;
    notify('Администратор создан');
    render();
  } catch (err) {
    if (err.status === 400 && err.data.errors) setFieldErrors(form, err.data.errors);
    else if (banner) banner.textContent = err.message;
  }
}

async function doDeleteAdmin(id) {
  if (!window.confirm('Удалить этого администратора?')) return;
  try {
    await api('DELETE', '/api/admin/admins/' + id);
    const d = await api('GET', '/api/admin/admins');
    S.admins = d.admins;
    notify('Администратор удалён');
    render();
  } catch (err) {
    notify('Ошибка: ' + err.message);
  }
}

// ---------- Старт ----------
(async function boot() {
  try {
    S.config = await api('GET', '/api/public/config');
  } catch (e) {
    S.config = { quotas: [], achievements: [], entSubjects: [], universities: [], specialties: [], schools: [], resultsPublished: false };
  }
  render();
})();
