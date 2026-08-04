'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const config = require('../config');
const { UPLOAD_MAX_BYTES, UPLOAD_MIME, DOC_FIELDS } = require('../constants');

// Гарантируем существование папки для загрузок.
if (!fs.existsSync(config.uploadDir)) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.uploadDir),
  filename: (req, file, cb) => {
    const ext = UPLOAD_MIME[file.mimetype] || 'bin';
    const name = Date.now() + '-' + crypto.randomBytes(8).toString('hex') + '.' + ext;
    cb(null, name);
  }
});

function fileFilter(req, file, cb) {
  if (UPLOAD_MIME[file.mimetype]) return cb(null, true);
  const err = new Error('Недопустимый тип файла. Разрешены PDF, JPG, PNG.');
  err.code = 'INVALID_FILE_TYPE';
  cb(err);
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: UPLOAD_MAX_BYTES, files: DOC_FIELDS.length }
});

// Принимаем по одному файлу на каждое известное поле-документ.
const uploadDocs = upload.fields(DOC_FIELDS.map((name) => ({ name, maxCount: 1 })));

// Удаляет уже сохранённые файлы (например, если заявку отклонили после загрузки).
function removeUploaded(files) {
  if (!files) return;
  for (const key of Object.keys(files)) {
    for (const f of files[key]) {
      fs.unlink(f.path, () => {});
    }
  }
}

// Обёртка над multer: превращает его ошибки в аккуратный JSON-ответ 400/413.
function handleUpload(req, res, next) {
  uploadDocs(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Файл слишком большой (максимум 5 МБ).' });
    }
    if (err.code === 'INVALID_FILE_TYPE') {
      return res.status(400).json({ error: err.message });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ error: 'Недопустимое поле с файлом.' });
    }
    return res.status(400).json({ error: 'Ошибка загрузки файла.' });
  });
}

module.exports = { handleUpload, removeUploaded, uploadDir: config.uploadDir };
