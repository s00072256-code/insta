import path from 'node:path';

const need = (name) => {
  const v = process.env[name]?.trim();
  if (!v) {
    console.error(`❌ ${name} sozlanmagan. .env.example faylga qarang.`);
    process.exit(1);
  }
  return v;
};
const opt = (name, def) => process.env[name]?.trim() || def;

export const config = {
  botToken: need('BOT_TOKEN'),
  databaseUrl: need('DATABASE_URL'),
  geminiKey: need('GEMINI_API_KEY'),
  // Bular bo'lmasa ham bot ishga tushadi va nima yetishmasligini o'zi aytadi
  adminIds: opt('ADMIN_IDS', '').split(',').map((s) => Number(s.trim())).filter(Boolean),
  igToken: opt('IG_ACCESS_TOKEN', ''),

  geminiModel: opt('GEMINI_MODEL', 'gemini-3.8-flash'),
  postLang: opt('POST_LANG', "o'zbek (lotin)"),
  publicUrl: opt('PUBLIC_URL', opt('RENDER_EXTERNAL_URL', '')).replace(/\/+$/, ''),
  port: Number(opt('PORT', '3000')),
  dataDir: path.resolve(opt('DATA_DIR', './data')),
  maxSourceSec: Number(opt('MAX_SOURCE_MINUTES', '60')) * 60,
  maxUploadBytes: Number(opt('MAX_UPLOAD_MB', '500')) * 1024 * 1024,

  // 720x1280: Render'ning 512 MB xotirasiga sig'adi
  width: 720,
  height: 1280,

  telegramApi: opt('TELEGRAM_API_ROOT', 'https://api.telegram.org'),
  geminiApi: opt('GEMINI_API_ROOT', 'https://generativelanguage.googleapis.com/v1beta'),
  igApi: opt('IG_API_ROOT', 'https://graph.instagram.com'),
  igVersion: opt('IG_API_VERSION', 'v25.0'),
};

/** Foydalanuvchiga ko'rsatish mumkin bo'lgan (tushunarli) xato. */
export class UserError extends Error {}
