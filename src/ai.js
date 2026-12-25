import fs from 'node:fs';
import { config, UserError } from './config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inline = (file, mimeType) => ({ inlineData: { mimeType, data: fs.readFileSync(file).toString('base64') } });

async function gemini(parts, schema) {
  const body = JSON.stringify({
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema },
  });
  for (let i = 0; ; i++) {
    let res;
    try {
      res = await fetch(`${config.geminiApi}/models/${config.geminiModel}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': config.geminiKey },
        body,
        signal: AbortSignal.timeout(5 * 60_000),
      });
    } catch (e) {
      if (i < 3) { await sleep(5000 * 2 ** i); continue; }
      throw new Error(`Gemini'ga ulanib bo'lmadi: ${e.message}`);
    }
    if (res.ok) {
      const d = await res.json();
      const text = d.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? '').join('');
      try {
        return JSON.parse(text);
      } catch {
        if (i < 2) continue;
        throw new UserError("AI javob bermadi (ehtimol mazmun filtri). Boshqa video bilan urinib ko'ring.");
      }
    }
    const errText = (await res.text()).slice(0, 500);
    if ((res.status === 429 || res.status >= 500) && i < 3) { await sleep(8000 * 2 ** i); continue; }
    console.error('Gemini', res.status, errText);
    if (res.status === 429) throw new UserError("Gemini limiti tugadi. Birozdan keyin qayta urinib ko'ring.");
    if (res.status === 404) throw new UserError(`Gemini modeli topilmadi: ${config.geminiModel}. GEMINI_MODEL ni yangilang.`);
    if (res.status === 400 || res.status === 403) throw new UserError("Gemini so'rovni rad etdi. GEMINI_API_KEY to'g'riligini tekshiring.");
    throw new Error(`Gemini HTTP ${res.status}`);
  }
}

const STR = { type: 'STRING' };
const CAPTION_RULES = `Post matni qoidalari: til - ${config.postLang}; birinchi qator e'tiborni tortsin; 2-4 qisqa jumla;
faqat videoda haqiqatan bor gaplarga tayan, hech narsa to'qima; oxirida bitta savol yoki chaqiriq; so'ng 3-5 ta mos hashtag; emoji kam.`;
const noteText = (note) => (note ? `\nMuallifning istagi: ${note}` : '');

/** "MM:SS", "HH:MM:SS" yoki sekund -> sekund */
export const toSec = (t) => String(t).trim().split(':').reduce((a, x) => a * 60 + Number(x), 0);

/** Eng qiziq lavhalarni va har biriga post matnini tanlaydi. */
export async function analyze({ audio, frames, title, note, duration, maxSec }) {
  const whole = duration <= maxSec + 1;
  const task = whole
    ? 'Video qisqa, u butunligicha bitta Reels bo\'ladi. "segments" da faqat bitta element qaytar.'
    : `Videodan Instagram Reels uchun eng kuchli, bir-birini takrorlamaydigan 1-3 ta lavhani tanla.
Har biri 15-${maxSec} sekund bo'lsin, gap boshidan boshlanib, fikr tugaganda tugasin va kontekstsiz ham tushunarli bo'lsin. Eng yaxshisini birinchi qo'y.`;
  const r = await gemini([
    ...(audio ? [inline(audio, 'audio/mp3')] : []),
    ...frames.map((f) => inline(f, 'image/jpeg')),
    { text: `Sen Instagram Reels muharririsan. ${audio ? 'Videoning audiosi va' : 'Videoda ovoz yo\'q, faqat'} kadrlari berilgan.
Nomi: ${title || "noma'lum"}. Davomiyligi: ${Math.round(duration)} sekund.${noteText(note)}

${task}
start va end - "MM:SS" ko'rinishida.
hook - video boshida ekranda chiqadigan 3-7 so'zli sarlavha, ${config.postLang} tilida, emojisiz.
caption - Instagram post matni.
${CAPTION_RULES}` },
  ], {
    type: 'OBJECT',
    properties: {
      segments: {
        type: 'ARRAY',
        items: { type: 'OBJECT', properties: { start: STR, end: STR, hook: STR, caption: STR }, required: ['start', 'end', 'hook', 'caption'] },
      },
    },
    required: ['segments'],
  });
  return normalizeSegments(r.segments ?? [], { duration, maxSec, whole });
}

export function normalizeSegments(list, { duration, maxSec, whole }) {
  const res = [];
  for (const s of list) {
    let start = whole ? 0 : toSec(s.start);
    let end = whole ? duration : toSec(s.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= duration) continue;
    end = Math.min(end, duration, start + maxSec + (whole ? 1 : 0));
    // Instagram 3 sekunddan qisqa Reelsni qabul qilmaydi
    if (end - start < 3) continue;
    res.push({ start, end, hook: String(s.hook ?? '').slice(0, 80), caption: String(s.caption ?? '').slice(0, 2200) });
    if (whole || res.length === 3) break;
  }
  if (!res.length) throw new UserError("Mos lavha topilmadi. Video kamida 3 sekund bo'lishi kerak; boshqa video yuborib ko'ring.");
  return res;
}

/** Qisqa lavha audiosidan vaqtli subtitr. */
export async function transcribe(audio, duration) {
  const r = await gemini([
    inline(audio, 'audio/mp3'),
    { text: `Audioni aytilgan tilida so'zma-so'z yozib ber, tarjima qilma (o'zbekcha bo'lsa lotin alifbosida).
Subtitr uchun 2-6 so'zli bo'laklarga bo'l. start va end - audio boshidan sekundlarda, kasr bilan (masalan 3.4). Audio uzunligi ${duration.toFixed(1)} sekund.
Nutq bo'lmasa bo'sh ro'yxat qaytar.` },
  ], {
    type: 'ARRAY',
    items: { type: 'OBJECT', properties: { start: { type: 'NUMBER' }, end: { type: 'NUMBER' }, text: STR }, required: ['start', 'end', 'text'] },
  });
  return normalizeSubs(r, duration);
}

export function normalizeSubs(list, duration) {
  const subs = (Array.isArray(list) ? list : [])
    .filter((s) => s.text?.trim() && Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.start < duration)
    .sort((a, b) => a.start - b.start)
    .map((s) => ({ start: s.start, end: Math.min(Math.max(s.end, s.start + 0.4), duration), text: s.text }));
  // Ustma-ust chiqmasin
  subs.forEach((s, i) => { if (subs[i + 1]) s.end = Math.min(s.end, subs[i + 1].start); });
  return subs.filter((s) => s.end > s.start);
}

export async function rewriteCaption(clip, note) {
  const r = await gemini([{ text: `Quyidagi Instagram post matnini boshqacha uslubda, yangi boshlanish bilan qayta yoz. Faktlarni o'zgartirma va qo'shma.
${CAPTION_RULES}${noteText(note)}

Video sarlavhasi: ${clip.hook}
Hozirgi matn:
${clip.caption}` }], { type: 'OBJECT', properties: { caption: STR }, required: ['caption'] });
  return r.caption.slice(0, 2200);
}
