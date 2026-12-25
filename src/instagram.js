import { createHash } from 'node:crypto';
import { config, UserError } from './config.js';
import { kvGet, kvSet } from './db.js';

const DAY = 86400_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (s) => createHash('sha256').update(s).digest('hex');

async function call(method, url, params) {
  const body = new URLSearchParams(params);
  const res = await fetch(method === 'GET' ? `${url}?${body}` : url, {
    method, ...(method === 'POST' && { body }), signal: AbortSignal.timeout(60_000),
  });
  const d = await res.json().catch(() => ({}));
  if (res.ok && !d.error) return d;
  const e = d.error ?? {};
  console.error('Instagram API:', res.status, e.code, e.error_subcode, e.message, e.error_user_msg ?? '');
  if (e.code === 190) {
    throw new UserError("Instagram tokeni eskirgan yoki noto'g'ri. Meta App Dashboard'dan yangisini olib, IG_ACCESS_TOKEN ni almashtiring.");
  }
  throw new UserError(`Instagram xatosi: ${e.error_user_msg || e.message || `HTTP ${res.status}`}`);
}

/** Token 60 kun yashaydi; bot uni o'zi yangilab, Neon'da saqlaydi. */
async function getToken() {
  if (!config.igToken) throw new UserError("IG_ACCESS_TOKEN sozlanmagan. README'dagi Instagram bo'limiga qarang.");
  const envHash = hash(config.igToken);
  let t = await kvGet('ig_token');
  if (t?.envHash !== envHash) {
    t = { envHash, token: config.igToken, refreshedAt: Date.now() };
    await kvSet('ig_token', t);
  }
  if (Date.now() - t.refreshedAt > 7 * DAY) {
    try {
      const r = await call('GET', `${config.igApi}/refresh_access_token`, { grant_type: 'ig_refresh_token', access_token: t.token });
      t = { envHash, token: r.access_token, refreshedAt: Date.now() };
      await kvSet('ig_token', t);
    } catch (e) {
      console.warn('Token yangilanmadi, eskisi ishlatiladi:', e.message);
    }
  }
  return t.token;
}
export const keepTokenFresh = () => (config.igToken ? getToken() : null);

const base = () => `${config.igApi}/${config.igVersion}`;

export async function account() {
  return call('GET', `${base()}/me`, { fields: 'user_id,username,account_type', access_token: await getToken() });
}

/** Reels joylaydi va { permalink } qaytaradi. */
export async function publishReel(videoUrl, caption, { pollMs = 10_000 } = {}) {
  const access_token = await getToken();
  const { user_id } = await account();

  const { id: container } = await call('POST', `${base()}/${user_id}/media`, {
    media_type: 'REELS', video_url: videoUrl, caption, share_to_feed: 'true', access_token,
  });

  const status = async () => (await call('GET', `${base()}/${container}`, { fields: 'status_code,status', access_token }));
  for (let i = 0; ; i++) {
    const s = await status();
    if (s.status_code === 'FINISHED') break;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new UserError(`Instagram videoni qabul qilmadi: ${s.status || s.status_code}`);
    if (i >= 60) throw new UserError("Instagram videoni juda uzoq qayta ishladi. Birozdan keyin qayta urinib ko'ring.");
    await sleep(pollMs);
  }

  let mediaId;
  try {
    mediaId = (await call('POST', `${base()}/${user_id}/media_publish`, { creation_id: container, access_token })).id;
  } catch (e) {
    // Javob yo'qolgan bo'lsa ham post chiqqan bo'lishi mumkin: ikki marta joylamaslik uchun tekshiramiz
    const s = await status().catch(() => null);
    if (s?.status_code !== 'PUBLISHED') throw e;
  }
  if (!mediaId) return { permalink: null };
  const m = await call('GET', `${base()}/${mediaId}`, { fields: 'permalink', access_token }).catch(() => ({}));
  return { permalink: m.permalink ?? null };
}
