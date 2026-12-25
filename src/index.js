import fs from 'node:fs';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { webhookCallback } from 'grammy';
import { config } from './config.js';
import { initDb, closeDb, one } from './db.js';
import { bot } from './bot.js';
import { clipPath } from './source.js';
import { startWorker, stopWorker } from './worker.js';
import { killChildren } from './run.js';
import { handleUpload } from './upload.js';

const secret = createHash('sha256').update(`webhook:${config.botToken}`).digest('hex');
const useWebhook = config.publicUrl.startsWith('https://');
const onUpdate = useWebhook && webhookCallback(bot, 'http', { secretToken: secret });

/** Instagram tayyor videoni shu yerdan oladi (faqat joylash paytida ochiq). */
async function serveMedia(req, res, token) {
  const clip = await one(`SELECT id FROM clips WHERE media_token=$1 AND status='publishing'`, [token]);
  const file = clip && clipPath(clip.id);
  if (!file || !fs.existsSync(file)) return res.writeHead(404).end();
  const { size } = fs.statSync(file);
  const head = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes' };
  let start = 0;
  let end = size - 1;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  const partial = m && (m[1] || m[2]);
  if (partial) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), end); } else start = Math.max(0, size - Number(m[2]));
    if (start > end) return res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
    head['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(partial ? 206 : 200, { ...head, 'content-length': end - start + 1 });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://x');
    const media = /^\/media\/([a-f0-9]{48})\.mp4$/.exec(pathname);
    const upload = /^\/upload\/([\w.]+)$/.exec(pathname);
    if (pathname === '/webhook' && req.method === 'POST' && onUpdate) await onUpdate(req, res);
    else if (media && ['GET', 'HEAD'].includes(req.method)) await serveMedia(req, res, media[1]);
    else if (upload) await handleUpload(req, res, upload[1]);
    else if (pathname === '/health' || pathname === '/') res.end('ok');
    else res.writeHead(404).end();
  } catch (e) {
    console.error('HTTP:', e.message);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
server.requestTimeout = 60 * 60_000; // katta fayl sekin internetda ham yuklansin

await initDb();
await bot.init();
server.listen(config.port, '0.0.0.0', () => console.log(`Server: ${config.port}-port`));
await startWorker(bot.api);
await bot.api.setMyCommands([
  { command: 'yukla', description: '20 MB dan katta video yuklash' },
  { command: 'sozlama', description: "Ko'rinish, subtitr, uzunlik" },
  { command: 'holat', description: 'Instagram ulanishini tekshirish' },
  { command: 'help', description: 'Yordam' },
]);
if (useWebhook) {
  await bot.api.setWebhook(`${config.publicUrl}/webhook`, { secret_token: secret, allowed_updates: ['message', 'callback_query'] });
  console.log(`Bot @${bot.botInfo.username} ishga tushdi (webhook)`);
} else {
  await bot.api.deleteWebhook();
  bot.start({ allowed_updates: ['message', 'callback_query'] }).catch((e) => { console.error(e.message); process.exit(1); });
  console.log(`Bot @${bot.botInfo.username} ishga tushdi (polling)`);
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try {
    await stopWorker();
    killChildren();
    if (!useWebhook) await bot.stop();
    await closeDb();
  } catch (e) {
    console.error("To'xtatish:", e.message);
  }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
