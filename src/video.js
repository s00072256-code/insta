import fs from 'node:fs';
import path from 'node:path';
import { config, UserError } from './config.js';
import { run } from './run.js';

const { width: W, height: H } = config;

export async function probe(file) {
  let d;
  try {
    d = JSON.parse(await run('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]));
  } catch {
    throw new UserError("Bu faylni video sifatida o'qib bo'lmadi.");
  }
  const v = d.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!v) throw new UserError("Faylda video yo'q.");
  const rot = Math.abs(Number(v.side_data_list?.find((s) => s.rotation != null)?.rotation ?? 0)) % 180;
  const [w, h] = rot === 90 ? [v.height, v.width] : [v.width, v.height];
  return {
    w, h,
    duration: Number(d.format.duration ?? v.duration ?? 0),
    hasAudio: d.streams.some((s) => s.codec_type === 'audio'),
  };
}

/** AI uchun kichik mono audio. */
export async function extractAudio(file, out, start = 0, dur = null) {
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(start), ...(dur ? ['-t', String(dur)] : []), '-i', file,
    '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-b:a', '24k', out]);
  return out;
}

/** AI video nima haqida ekanini ko'rishi uchun bir nechta kadr. */
export async function extractFrames(file, dir, duration, count = 4) {
  const res = [];
  for (let i = 0; i < count; i++) {
    const out = path.join(dir, `frame${i}.jpg`);
    await run('ffmpeg', ['-y', '-v', 'error', '-ss', ((duration * (i + 0.5)) / count).toFixed(2), '-i', file,
      '-frames:v', '1', '-vf', "scale='min(640,iw)':-2", '-q:v', '5', out]).catch(() => {});
    if (fs.existsSync(out)) res.push(out);
  }
  return res;
}

const assTime = (s) => {
  const cs = Math.max(0, Math.round(s * 100));
  const p = (n) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
};
const assText = (t) => t
  .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
  .replace(/\\/g, '/').replace(/\{/g, '(').replace(/\}/g, ')')
  .replace(/\s+/g, ' ').trim();

function buildAss({ hook, subs, duration }) {
  const lines = [];
  const hookText = assText(hook ?? '');
  if (hookText) lines.push(`Dialogue: 1,${assTime(0)},${assTime(Math.min(4, duration))},Hook,,0,0,0,,{\\fad(150,250)}${hookText}`);
  for (const s of subs) {
    const text = assText(s.text);
    if (text) lines.push(`Dialogue: 0,${assTime(s.start)},${assTime(s.end)},Sub,,0,0,0,,${text}`);
  }
  // Pastki ~20% ni Instagram tugmalari yopadi, shuning uchun subtitr balandroq turadi
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,DejaVu Sans,46,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,4,1,2,60,60,300,1
Style: Hook,DejaVu Sans,50,&H0000E5FF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,1,8,60,60,170,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`;
}

export async function renderShort({ file, info, start, end, layout, hook, subs, workDir, out }) {
  const dur = end - start;
  fs.writeFileSync(path.join(workDir, 'subs.ass'), buildAss({ hook, subs, duration: dur }));

  // Video allaqachon vertikal bo'lsa, xira fon kerak emas
  const fill = layout === 'crop' || info.w / info.h <= 0.62;
  const frame = fill
    ? `[0:v:0]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`
    : `[0:v:0]split[a][b];` +
      `[a]scale=180:320:force_original_aspect_ratio=increase,crop=180:320,boxblur=8:2,scale=${W}:${H},eq=brightness=-0.12[bg];` +
      `[b]scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];` +
      `[bg][fg]overlay=(W-w)/2:(H-h)/2`;

  // Avval alohida vaqtinchalik papkaga yozamiz: chala fayl hech qachon tayyor deb olinmasin.
  // Natija 19 MB dan oshmasin: bot faylni keyin Telegramdan qayta ola olishi kerak (limit 20 MB)
  const kbps = Math.min(4000, Math.floor((18 * 8 * 1024) / dur) - 128);
  await run('ffmpeg', [
    '-y', '-v', 'error', '-ss', start.toFixed(2), '-t', dur.toFixed(2), '-i', path.resolve(file),
    '-filter_complex', `${frame},setsar=1,fps=30,ass=subs.ass,format=yuv420p[v]`,
    '-map', '[v]', ...(info.hasAudio ? ['-map', '0:a:0', '-af', 'loudnorm=I=-14:TP=-1.5', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2'] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', `${kbps}k`, '-bufsize', `${kbps}k`,
    '-g', '60', '-threads', '2', '-movflags', '+faststart', '-map_metadata', '-1', 'out.mp4',
  ], { cwd: workDir });
  fs.renameSync(path.join(workDir, 'out.mp4'), out);
}
