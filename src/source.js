import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config, UserError } from './config.js';
import { run } from './run.js';

export const srcDir = path.join(config.dataDir, 'src');
export const clipDir = path.join(config.dataDir, 'clips');
export const tmpDir = path.join(config.dataDir, 'tmp');
for (const d of [srcDir, clipDir, tmpDir]) fs.mkdirSync(d, { recursive: true });

export const srcPath = (jobId) => path.join(srcDir, `${jobId}.mp4`);
export const clipPath = (clipId) => path.join(clipDir, `${clipId}.mp4`);

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

/** Matndan YouTube havolasini topadi. Faqat YouTube domenlari qabul qilinadi. */
export function findYoutubeUrl(text = '') {
  for (const raw of text.match(/https?:\/\/\S+/g) ?? []) {
    try {
      const u = new URL(raw);
      if (YT_HOSTS.has(u.hostname)) return { url: u.href, raw };
    } catch { /* noto'g'ri havola */ }
  }
  return null;
}

export async function downloadTelegram(api, fileId, dest) {
  const f = await api.getFile(fileId);
  const res = await fetch(`${config.telegramApi}/file/bot${config.botToken}/${f.file_path}`);
  if (!res.ok) throw new Error(`Telegram fayl yuklash: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(`${dest}.part`));
  fs.renameSync(`${dest}.part`, dest);
}

async function downloadYoutube(url, jobId) {
  const base = ['--no-playlist', '--js-runtimes', 'node', '--no-warnings', '--no-progress'];
  try {
    const info = JSON.parse(await run('yt-dlp', [...base, '-J', '--', url], { timeoutMs: 3 * 60_000 }));
    if (info.is_live) throw new UserError("Jonli efirni qirqib bo'lmaydi, u tugagach yuboring.");
    if (info.duration > config.maxSourceSec) {
      throw new UserError(`Video juda uzun. Eng ko'pi ${config.maxSourceSec / 60} daqiqa.`);
    }
    await run('yt-dlp', [
      ...base,
      '-f', 'bv*[height<=720][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b',
      '--merge-output-format', 'mp4', '--remux-video', 'mp4',
      '-o', path.join(srcDir, `${jobId}.%(ext)s`),
      '--', url,
    ]);
    return info.title ?? '';
  } catch (e) {
    if (e instanceof UserError) throw e;
    console.error('yt-dlp:', e.message);
    if (e.code === 'ENOENT') throw new UserError("Serverda yt-dlp o'rnatilmagan.");
    if (/not a bot|HTTP Error 429|HTTP Error 403/i.test(e.stderr ?? '')) {
      throw new UserError(
        "YouTube bu serverga videoni bermadi (server IP'larini cheklaydi).\n\n" +
        'Videoning faylini yuboring: 20 MB gacha shu yerga, kattasini /yukla orqali.');
    }
    if (/private video|unavailable|removed|confirm your age/i.test(e.stderr ?? '')) {
      throw new UserError("Bu YouTube video ochilmadi: yopiq, o'chirilgan yoki yosh cheklovi bor.");
    }
    throw new UserError("YouTube'dan yuklab bo'lmadi. Video faylini yuborib ko'ring (/yukla).");
  }
}

/** Manba fayl diskda bo'lmasa (Render qayta ishga tushgan bo'lsa) qayta yuklaydi. */
export async function ensureSource(api, job) {
  const dest = srcPath(job.id);
  if (fs.existsSync(dest)) return { file: dest, title: job.title };
  let title = job.title;
  if (job.source_type === 'telegram') await downloadTelegram(api, job.source_ref, dest);
  else if (job.source_type === 'youtube') title = await downloadYoutube(job.source_ref, job.id);
  else throw new UserError("Server qayta ishga tushgani uchun yuklangan fayl o'chib ketdi. /yukla orqali qayta yuklang.");
  if (!fs.existsSync(dest)) throw new Error('Manba fayl yaratilmadi');
  return { file: dest, title };
}

/** Eski vaqtinchalik fayllarni tozalaydi. */
export function cleanup(maxAgeMs = 6 * 3600_000) {
  for (const dir of [srcDir, clipDir, tmpDir]) {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      try {
        if (Date.now() - fs.statSync(p).mtimeMs > maxAgeMs) fs.rmSync(p, { recursive: true, force: true });
      } catch { /* fayl allaqachon o'chgan */ }
    }
  }
}
