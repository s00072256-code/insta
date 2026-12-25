import { Bot, InlineKeyboard } from 'grammy';
import { config, UserError } from './config.js';
import { q, one, kvGet, kvSet, kvDel, getSettings } from './db.js';
import { findYoutubeUrl } from './source.js';
import { rewriteCaption } from './ai.js';
import { account } from './instagram.js';
import { uploadLink } from './upload.js';
import { kick, createClip, clipKeyboard, sendCaption } from './worker.js';

const TG_LIMIT = 20 * 1024 * 1024;

export const bot = new Bot(config.botToken, { client: { apiRoot: config.telegramApi } });

bot.command('id', (ctx) => ctx.reply(`Sizning Telegram ID: ${ctx.from.id}`));

// Bot sizning Instagram'ingizga post joylaydi, shuning uchun faqat ADMIN_IDS ishlata oladi
bot.use(async (ctx, next) => {
  if (ctx.chat?.type === 'private' && config.adminIds.includes(ctx.from?.id)) return next();
  if (ctx.chat?.type === 'private' && ctx.message) await ctx.reply(`Bu shaxsiy bot.\nSiz egasi bo'lsangiz, ADMIN_IDS ga shu raqamni yozing: ${ctx.from.id}`);
});

const HELP = `Menga video yoki YouTube havolasini yuboring. Men:

1. eng qiziq joyini topaman
2. vertikal short qilib, subtitr qo'yaman
3. post matnini yozaman
4. siz tasdiqlasangiz, Instagram'ga joylayman

Video izohiga yoki havola yoniga istagingizni yozsangiz bo'ladi, masalan: "narx haqidagi joyini ol".

/yukla – 20 MB dan katta video yuklash
/sozlama – ko'rinish, subtitr, uzunlik
/holat – Instagram ulanishini tekshirish`;
bot.command(['start', 'help'], (ctx) => ctx.reply(HELP));

bot.command('yukla', (ctx) => {
  if (!config.publicUrl) return ctx.reply('Bu imkoniyat faqat bot serverda (Render) turganda ishlaydi.');
  return ctx.reply(`Katta videoni shu sahifadan yuklang (${config.maxUploadBytes / 1048576} MB gacha). Havola 1 soat ishlaydi, uni hech kimga bermang:\n${uploadLink(ctx.from.id)}`,
    { link_preview_options: { is_disabled: true } });
});

bot.command('holat', async (ctx) => {
  try {
    const a = await account();
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM clips WHERE status='published'`);
    await ctx.reply(`✅ Instagram ulangan: @${a.username}\nBot orqali joylangan: ${n} ta`);
  } catch (e) {
    await ctx.reply(`❌ ${e instanceof UserError ? e.message : "Instagram'ga ulanib bo'lmadi."}`);
  }
});

const settingsView = (s) => ({
  text: "Sozlamalar (o'zgartirish uchun bosing). Yangi tayyorlanadigan videolarga ta'sir qiladi.",
  kb: new InlineKeyboard()
    .text(`Ko'rinish: ${s.layout === 'blur' ? 'xira fon' : "to'liq ekran (chetlari kesiladi)"}`, 'set:layout').row()
    .text(`Subtitr: ${s.subtitles ? 'bor' : "yo'q"}`, 'set:subs').row()
    .text(`Eng uzuni: ${s.max_sec} s`, 'set:max'),
});
bot.command('sozlama', async (ctx) => {
  const v = settingsView(await getSettings(ctx.from.id));
  await ctx.reply(v.text, { reply_markup: v.kb });
});
bot.callbackQuery(/^set:(layout|subs|max)$/, async (ctx) => {
  const sql = {
    layout: `layout = CASE layout WHEN 'blur' THEN 'crop' ELSE 'blur' END`,
    subs: 'subtitles = NOT subtitles',
    max: 'max_sec = CASE max_sec WHEN 30 THEN 60 WHEN 60 THEN 90 ELSE 30 END',
  }[ctx.match[1]];
  await getSettings(ctx.from.id);
  const v = settingsView(await one(`UPDATE settings SET ${sql} WHERE user_id=$1 RETURNING *`, [ctx.from.id]));
  await ctx.answerCallbackQuery();
  await ctx.editMessageText(v.text, { reply_markup: v.kb });
});

async function addJob(ctx, type, ref, note, title = '') {
  await q('INSERT INTO jobs (user_id, chat_id, source_type, source_ref, note, title) VALUES ($1,$2,$3,$4,$5,$6)',
    [ctx.from.id, ctx.chat.id, type, ref, note.slice(0, 500), title.slice(0, 200)]);
  const { n } = await one(`SELECT (SELECT count(*) FROM jobs WHERE status IN ('queued','working')) + (SELECT count(*) FROM clips WHERE status IN ('queued','rendering')) AS n`);
  await ctx.reply(n > 1 ? `👍 Qabul qilindi. Navbatda ${n - 1} ta ish bor.` : '👍 Qabul qilindi.');
  kick();
}

bot.on(['message:video', 'message:document', 'message:animation', 'message:video_note'], async (ctx) => {
  const m = ctx.message;
  const f = m.video ?? m.animation ?? m.video_note ?? m.document;
  if (m.document && !m.animation && !m.document.mime_type?.startsWith('video/')) return ctx.reply('Bu video fayl emas.');
  if (f.file_size > TG_LIMIT) {
    return ctx.reply("Telegram botlarga 20 MB dan katta faylni bermaydi. Bu videoni /yukla orqali yuklang.");
  }
  await addJob(ctx, 'telegram', f.file_id, m.caption ?? '', f.file_name ?? '');
});

const editKey = (ctx) => `edit:${ctx.from.id}`;
/** Faqat shu foydalanuvchining, hali joylanmagan klipi. */
const readyClip = (ctx, id) => one(
  `SELECT c.*, j.note FROM clips c JOIN jobs j ON j.id=c.job_id WHERE c.id=$1 AND j.user_id=$2 AND c.status='ready'`, [id, ctx.from.id]);
const gone = (ctx) => ctx.answerCallbackQuery({ text: 'Bu video endi mavjud emas yoki allaqachon joylangan.', show_alert: true });

bot.command('bekor', async (ctx) => { await kvDel(editKey(ctx)); await ctx.reply("Bo'ldi, matn o'zgarmadi."); });

bot.on('message:text', async (ctx) => {
  const text = ctx.message.text;
  const yt = findYoutubeUrl(text);
  if (yt) return addJob(ctx, 'youtube', yt.url, text.replace(yt.raw, '').trim());

  const clipId = await kvGet(editKey(ctx));
  if (clipId) {
    if (text.length > 2200) return ctx.reply(`Matn ${text.length} belgi. Instagram 2200 belgigacha qabul qiladi, qisqartirib yuboring.`);
    await kvDel(editKey(ctx));
    const clip = await readyClip(ctx, clipId);
    if (!clip) return ctx.reply('Bu video endi mavjud emas yoki allaqachon joylangan.');
    return sendCaption(ctx.chat.id, await one('UPDATE clips SET caption=$2 WHERE id=$1 RETURNING *', [clipId, text]));
  }
  await ctx.reply('Video yoki YouTube havolasini yuboring. Yordam: /help');
});

bot.callbackQuery(/^pick:(\d+):(\d+|all)$/, async (ctx) => {
  const [, jobId, which] = ctx.match;
  const job = await one('SELECT segments FROM jobs WHERE id=$1 AND user_id=$2', [jobId, ctx.from.id]);
  if (!job?.segments) return gone(ctx);
  const existing = await q(`SELECT seg FROM clips WHERE job_id=$1 AND status NOT IN ('failed','cancelled')`, [jobId]);
  const taken = new Set(existing.map((c) => c.seg));
  const idx = (which === 'all' ? job.segments.map((_, i) => i) : [Number(which)]).filter((i) => !taken.has(i));
  if (!idx.length) return ctx.answerCallbackQuery({ text: 'Bu lavha allaqachon tayyorlangan yoki navbatda.' });
  await ctx.answerCallbackQuery({ text: 'Navbatga qo\'yildi' });
  for (const i of idx) await createClip(jobId, i);
});

bot.callbackQuery(/^pub:(\d+)$/, async (ctx) => {
  const id = ctx.match[1];
  // Atomik: tugma ikki marta bosilsa ham bitta post chiqadi
  const row = await one(`UPDATE clips c SET status='pub_queued' FROM jobs j
    WHERE c.id=$1 AND j.id=c.job_id AND j.user_id=$2 AND c.status='ready' RETURNING c.id`, [id, ctx.from.id]);
  if (!row) return gone(ctx);
  await ctx.answerCallbackQuery({ text: 'Joylanmoqda...' });
  await ctx.editMessageReplyMarkup().catch(() => {});
  kick();
});

bot.callbackQuery(/^edit:(\d+)$/, async (ctx) => {
  if (!await readyClip(ctx, ctx.match[1])) return gone(ctx);
  await kvSet(editKey(ctx), Number(ctx.match[1]));
  await ctx.answerCallbackQuery();
  await ctx.reply('Yangi post matnini yuboring. Fikringizdan qaytsangiz: /bekor');
});

bot.callbackQuery(/^regen:(\d+)$/, async (ctx) => {
  const clip = await readyClip(ctx, ctx.match[1]);
  if (!clip) return gone(ctx);
  await ctx.answerCallbackQuery({ text: 'Yangi matn yozilmoqda...' });
  await ctx.editMessageReplyMarkup().catch(() => {});
  // Webhook'ni ushlab turmaslik uchun fonda bajariladi
  rewriteCaption(clip, clip.note)
    .then(async (caption) => sendCaption(ctx.chat.id, await one('UPDATE clips SET caption=$2 WHERE id=$1 RETURNING *', [clip.id, caption])))
    .catch(async (e) => {
      console.error('Matn:', e.message);
      await ctx.reply(`❌ ${e instanceof UserError ? e.message : "Yangi matn yozib bo'lmadi."}`, { reply_markup: clipKeyboard(clip.id) });
    })
    .catch((e) => console.error('Matn xabari:', e.message));
});

bot.callbackQuery(/^del:(\d+)$/, async (ctx) => {
  if (!await readyClip(ctx, ctx.match[1])) return gone(ctx);
  await q(`UPDATE clips SET status='cancelled' WHERE id=$1`, [ctx.match[1]]);
  await ctx.answerCallbackQuery({ text: 'Bekor qilindi' });
  await ctx.editMessageReplyMarkup().catch(() => {});
});

bot.catch((e) => console.error('Bot xatosi:', e.error?.message ?? e.message));
