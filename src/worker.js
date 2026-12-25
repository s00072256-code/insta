import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { InputFile, InlineKeyboard } from 'grammy';
import { config, UserError } from './config.js';
import { q, one, getSettings } from './db.js';
import * as src from './source.js';
import * as video from './video.js';
import * as ai from './ai.js';
import { publishReel, keepTokenFresh } from './instagram.js';

const MAX_ATTEMPTS = 3;
let api;
let current = null; // { table, id, back }
let wake = () => {};
let stopping = false;

export const kick = () => wake();
export const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export const clipKeyboard = (id) => new InlineKeyboard()
  .text("✅ Instagram'ga joylash", `pub:${id}`).row()
  .text("✏️ Matnni o'zgartirish", `edit:${id}`).text('🔄 Boshqa matn', `regen:${id}`).row()
  .text('🗑 Bekor qilish', `del:${id}`);

export const sendCaption = (chatId, clip) =>
  api.sendMessage(chatId, clip.caption || '(post matni bo\'sh)', {
    reply_markup: clipKeyboard(clip.id), link_preview_options: { is_disabled: true },
  });

export async function createClip(jobId, idx) {
  const job = await one('SELECT segments FROM jobs WHERE id=$1', [jobId]);
  const s = job?.segments?.[idx];
  if (!s) return null;
  const clip = await one(
    `INSERT INTO clips (job_id, seg, start_s, end_s, hook, caption, media_token) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [jobId, idx, s.start, s.end, s.hook, s.caption, randomBytes(24).toString('hex')]);
  kick();
  return clip;
}

async function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(src.tmpDir, 'w-'));
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Bitta xabarni yangilab, jarayonni ko'rsatadi. */
async function progress(chatId, text) {
  const m = await api.sendMessage(chatId, text);
  return {
    set: (t) => api.editMessageText(chatId, m.message_id, t).catch(() => {}),
    done: () => api.deleteMessage(chatId, m.message_id).catch(() => {}),
  };
}

async function analyzeJob(job) {
  const p = await progress(job.chat_id, '⏬ Video olinmoqda...');
  try {
    const { file, title } = await src.ensureSource(api, job);
    if (title !== job.title) await q('UPDATE jobs SET title=$2 WHERE id=$1', [job.id, title]);
    const info = await video.probe(file);
    if (info.duration > config.maxSourceSec) throw new UserError(`Video juda uzun. Eng ko'pi ${config.maxSourceSec / 60} daqiqa.`);
    await p.set("🧠 AI eng qiziq joylarini qidiryapti...");
    const { max_sec: maxSec } = await getSettings(job.user_id);
    const segments = await withTmp(async (dir) => ai.analyze({
      audio: info.hasAudio ? await video.extractAudio(file, path.join(dir, 'a.mp3')) : null,
      frames: await video.extractFrames(file, dir, info.duration),
      title, note: job.note, duration: info.duration, maxSec,
    }));
    await q(`UPDATE jobs SET segments=$2, status='done' WHERE id=$1`, [job.id, JSON.stringify(segments)]);

    if (segments.length === 1) {
      await createClip(job.id, 0);
      return;
    }
    const kb = new InlineKeyboard();
    segments.forEach((s, i) => kb.text(`${i + 1}`, `pick:${job.id}:${i}`));
    kb.row().text('Hammasini tayyorla', `pick:${job.id}:all`);
    await api.sendMessage(job.chat_id,
      `Shu lavhalar topildi:\n\n${segments.map((s, i) => `${i + 1}. ${s.hook}\n    ${mmss(s.start)} – ${mmss(s.end)} (${Math.round(s.end - s.start)} s)`).join('\n\n')}\n\nQaysi birini tayyorlay?`,
      { reply_markup: kb });
  } finally {
    await p.done();
  }
}

async function renderClip(clip, job) {
  const p = await progress(job.chat_id, `🎬 "${clip.hook || 'Lavha'}" tayyorlanmoqda...`);
  try {
    const { file } = await src.ensureSource(api, job);
    const info = await video.probe(file);
    const st = await getSettings(job.user_id);
    const out = src.clipPath(clip.id);
    const dur = clip.end_s - clip.start_s;
    let subsFailed = false;
    await withTmp(async (dir) => {
      let subs = [];
      if (st.subtitles && info.hasAudio) {
        await p.set('💬 Subtitr yozilmoqda...');
        try {
          subs = await ai.transcribe(await video.extractAudio(file, path.join(dir, 'c.mp3'), clip.start_s, dur), dur);
        } catch (e) {
          console.error('Subtitr:', e.message);
          subsFailed = true;
        }
      }
      await p.set('🎬 Montaj qilinmoqda. Bepul serverda bu ancha vaqt oladi...');
      await video.renderShort({ file, info, start: clip.start_s, end: clip.end_s, layout: st.layout, hook: clip.hook, subs, workDir: dir, out });
    });
    await p.set('📤 Yuborilmoqda...');
    const m = await api.sendVideo(job.chat_id, new InputFile(out), {
      caption: subsFailed ? "⚠️ Subtitr yozib bo'lmadi, video subtitrsiz." : undefined,
      width: config.width, height: config.height, duration: Math.round(dur), supports_streaming: true,
    });
    const updated = await one(`UPDATE clips SET status='ready', file_id=$2 WHERE id=$1 RETURNING *`, [clip.id, m.video.file_id]);
    await sendCaption(job.chat_id, updated);
  } finally {
    await p.done();
  }
}

async function publishClip(clip, job) {
  const p = await progress(job.chat_id, "📲 Instagram'ga joylanmoqda...");
  try {
    if (!config.publicUrl) throw new UserError("PUBLIC_URL sozlanmagan. Instagram videoni internet orqali oladi, shuning uchun bot serverda (Render) turishi kerak.");
    const out = src.clipPath(clip.id);
    if (!fs.existsSync(out)) await src.downloadTelegram(api, clip.file_id, out);
    const { permalink } = await publishReel(`${config.publicUrl}/media/${clip.media_token}.mp4`, clip.caption);
    await q(`UPDATE clips SET status='published', permalink=$2, published_at=now() WHERE id=$1`, [clip.id, permalink]);
    fs.rmSync(out, { force: true });
    await api.sendMessage(job.chat_id, `✅ Instagram'ga joylandi!${permalink ? `\n${permalink}` : ''}`);
  } finally {
    await p.done();
  }
}

/** Navbatdagi ishni oladi. Tartib: joylash > montaj > tahlil. */
async function claim() {
  for (const [from, to, fn] of [['pub_queued', 'publishing', publishClip], ['queued', 'rendering', renderClip]]) {
    const clip = await one(
      `UPDATE clips SET status=$2, attempts=attempts+1
       WHERE id=(SELECT id FROM clips WHERE status=$1 ORDER BY id LIMIT 1) AND status=$1 RETURNING *`, [from, to]);
    if (clip) {
      const job = await one('SELECT * FROM jobs WHERE id=$1', [clip.job_id]);
      return { table: 'clips', row: clip, back: from, onFail: to === 'publishing' ? 'ready' : 'failed', chatId: job.chat_id, exec: () => fn(clip, job) };
    }
  }
  const job = await one(
    `UPDATE jobs SET status='working', attempts=attempts+1
     WHERE id=(SELECT id FROM jobs WHERE status='queued' ORDER BY id LIMIT 1) AND status='queued' RETURNING *`);
  return job && { table: 'jobs', row: job, back: 'queued', onFail: 'failed', chatId: job.chat_id, exec: () => analyzeJob(job) };
}

async function step() {
  const w = await claim();
  if (!w) return false;
  current = { table: w.table, id: w.row.id, back: w.back };
  try {
    if (w.back !== 'pub_queued' && w.row.attempts > MAX_ATTEMPTS) {
      throw new UserError("Bu video serverni bir necha marta to'xtatib qo'ydi (xotira yetmagan bo'lishi mumkin). Qisqaroq video yuboring yoki kuchliroq Render tarifiga o'ting.");
    }
    await w.exec();
  } catch (e) {
    if (stopping) return false;
    if (!(e instanceof UserError)) console.error(`${w.table}#${w.row.id}:`, e);
    await q(`UPDATE ${w.table} SET status=$2 WHERE id=$1`, [w.row.id, w.onFail]);
    const text = e instanceof UserError ? e.message : 'Kutilmagan xato. Tafsiloti Render loglarida.';
    await api.sendMessage(w.chatId, `❌ ${text}`, w.onFail === 'ready' ? { reply_markup: clipKeyboard(w.row.id) } : {}).catch(() => {});
  } finally {
    current = null;
  }
  return true;
}

/** Oldingi ishga tushishda uzilib qolgan ishlarni tiklaydi. */
async function recover() {
  await q(`UPDATE jobs SET status='queued' WHERE status='working'`);
  await q(`UPDATE clips SET status='queued' WHERE status='rendering'`);
  // Joylash paytida uzilgan bo'lsa avtomatik qaytarmaymiz: post ikki marta chiqib ketishi mumkin
  const lost = await q(`UPDATE clips c SET status='ready' FROM jobs j WHERE c.status='publishing' AND j.id=c.job_id RETURNING c.id, c.hook, j.chat_id`);
  for (const c of lost) {
    await api.sendMessage(c.chat_id, `⚠️ "${c.hook}" joylanayotganda server qayta ishga tushdi. Avval Instagram'ni tekshiring; post chiqmagan bo'lsa, qayta joylang.`,
      { reply_markup: clipKeyboard(c.id) }).catch(() => {});
  }
}

export async function startWorker(botApi) {
  api = botApi;
  await recover();
  src.cleanup();

  // Render bepul tarifi 15 daqiqa so'rovsiz qolsa uxlaydi: uzoq montaj paytida o'zimizni uyg'oq tutamiz
  setInterval(() => {
    if (current && config.publicUrl) fetch(`${config.publicUrl}/health`).catch(() => {});
  }, 5 * 60_000).unref();
  setInterval(() => {
    if (!current) src.cleanup();
    Promise.resolve(keepTokenFresh()).catch((e) => console.warn('Token:', e.message));
  }, 3600_000).unref();

  (async () => {
    while (!stopping) {
      // Kutishni bazaga qarashdan oldin tayyorlaymiz, oradagi kick() yo'qolmasin
      const signal = new Promise((r) => { wake = r; });
      let busy = false;
      try {
        busy = await step();
      } catch (e) {
        console.error('Worker:', e);
        await new Promise((r) => setTimeout(r, 10_000));
        busy = true;
      }
      if (!busy) await signal; // bo'sh paytda Neon'ga so'rov yubormaymiz, u ham uxlay oladi
    }
  })();
}

export async function stopWorker() {
  stopping = true;
  if (current && current.back !== 'pub_queued') {
    await q(`UPDATE ${current.table} SET status=$2, attempts=GREATEST(attempts-1,0) WHERE id=$1`, [current.id, current.back]);
  }
}
