import fs from 'node:fs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import { one, q } from './db.js';
import { srcPath } from './source.js';
import { kick } from './worker.js';

const sign = (p) => createHmac('sha256', config.botToken).update(`upload:${p}`).digest('hex').slice(0, 40);

/** Bir soat ishlaydigan shaxsiy yuklash havolasi. */
export function uploadLink(userId) {
  const p = `${userId}.${Date.now() + 3600_000}`;
  return `${config.publicUrl}/upload/${p}.${sign(p)}`;
}

function verify(token) {
  const [uid, exp, sig = ''] = token.split('.');
  const good = Buffer.from(sign(`${uid}.${exp}`));
  const got = Buffer.from(sig);
  if (good.length !== got.length || !timingSafeEqual(good, got)) return null;
  if (Number(exp) < Date.now() || !config.adminIds.includes(Number(uid))) return null;
  return Number(uid);
}

const page = `<!doctype html><html lang="uz"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Video yuklash</title>
<style>body{font:17px system-ui;max-width:26rem;margin:12vh auto;padding:0 1.2rem;color:#1b1b1f;background:#fafafa}
input,textarea,button{font:inherit;width:100%;box-sizing:border-box;margin:.5rem 0}textarea{padding:.6rem;border:1px solid #bbb;border-radius:8px}
button{padding:.8rem;border:0;border-radius:8px;background:#c13584;color:#fff;font-weight:600}button:disabled{opacity:.5}progress{width:100%}
@media(prefers-color-scheme:dark){body{background:#17171a;color:#eee}textarea{background:#222;color:#eee}}</style>
<h1>Video yuklash</h1><label>Video fayl<input type="file" id="f" accept="video/*"></label>
<label>AI uchun izoh (ixtiyoriy)<textarea id="n" rows="3" maxlength="500"></textarea></label>
<button id="b">Yuklash</button><progress id="p" max="1" value="0" hidden></progress><p id="s" role="status"></p>
<script>
const $=i=>document.getElementById(i);
$('b').onclick=()=>{const f=$('f').files[0];if(!f){$('s').textContent='Avval video tanlang.';return}
if(f.size>${config.maxUploadBytes}){$('s').textContent='Fayl juda katta. Eng ko\\'pi ${config.maxUploadBytes / 1048576} MB.';return}
const x=new XMLHttpRequest();x.open('PUT',location.pathname);x.setRequestHeader('x-meta',encodeURIComponent(JSON.stringify({name:f.name,note:$('n').value})));
$('b').disabled=true;$('p').hidden=false;$('s').textContent='Yuklanmoqda, sahifani yopmang...';
x.upload.onprogress=e=>$('p').value=e.loaded/e.total;
x.onload=()=>{const ok=x.status===200;$('s').textContent=ok?'Yuklandi! Endi Telegramga qayting.':'Xato: '+x.responseText;$('b').disabled=ok};
x.onerror=()=>{$('s').textContent='Aloqa uzildi. Qayta urinib ko\\'ring.';$('b').disabled=false};x.send(f)};
</script></html>`;

export async function handleUpload(req, res, token) {
  const reply = (code, text, type = 'text/plain') => res.writeHead(code, { 'content-type': `${type}; charset=utf-8` }).end(text);
  const uid = verify(token);
  if (!uid) return reply(403, 'Havola eskirgan. Botga /yukla deb yozib, yangisini oling.');
  if (req.method === 'GET') return reply(200, page, 'text/html');
  if (req.method !== 'PUT') return reply(405, "Noto'g'ri so'rov");

  let meta = {};
  try { meta = JSON.parse(decodeURIComponent(req.headers['x-meta'] ?? '%7B%7D')); } catch { /* izohsiz davom etamiz */ }
  const { id } = await one(`INSERT INTO jobs (user_id, chat_id, source_type, source_ref, note, title, status)
    VALUES ($1,$1,'upload','',$2,$3,'uploading') RETURNING id`,
  [uid, String(meta.note ?? '').slice(0, 500), String(meta.name ?? '').slice(0, 200)]);
  const part = `${srcPath(id)}.part`;
  let size = 0;
  const limit = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      cb(size > config.maxUploadBytes ? new Error('TOO_BIG') : null, chunk);
    },
  });
  try {
    await pipeline(req, limit, fs.createWriteStream(part));
    if (!size) throw new Error('EMPTY');
    fs.renameSync(part, srcPath(id));
    await q(`UPDATE jobs SET status='queued' WHERE id=$1`, [id]);
    kick();
    reply(200, 'OK');
  } catch (e) {
    fs.rmSync(part, { force: true });
    await q('DELETE FROM jobs WHERE id=$1', [id]);
    if (!res.destroyed && !res.headersSent) reply(400, e.message === 'TOO_BIG' ? 'Fayl juda katta.' : 'Yuklash uzildi.');
  }
}
