import pg from 'pg';
import { config } from './config.js';

const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 4,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 20_000,
});
// Neon bo'sh ulanishlarni uzib qo'yadi - bu bot qulashiga sabab bo'lmasin
pool.on('error', (e) => console.warn('DB ulanishi uzildi:', e.message));

export const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
export const one = async (sql, params) => (await q(sql, params))[0];
export const closeDb = () => pool.end();

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS settings (
      user_id   BIGINT PRIMARY KEY,
      layout    TEXT NOT NULL DEFAULT 'blur',
      subtitles BOOLEAN NOT NULL DEFAULT true,
      max_sec   INT NOT NULL DEFAULT 60
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id          SERIAL PRIMARY KEY,
      user_id     BIGINT NOT NULL,
      chat_id     BIGINT NOT NULL,
      source_type TEXT NOT NULL,            -- telegram | youtube | upload
      source_ref  TEXT NOT NULL,
      note        TEXT NOT NULL DEFAULT '',
      title       TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'queued', -- queued | working | done | failed
      segments    JSONB,
      attempts    INT NOT NULL DEFAULT 0,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS clips (
      id           SERIAL PRIMARY KEY,
      job_id       INT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      seg          INT NOT NULL,
      start_s      REAL NOT NULL,
      end_s        REAL NOT NULL,
      hook         TEXT NOT NULL DEFAULT '',
      caption      TEXT NOT NULL DEFAULT '',
      -- queued | rendering | ready | pub_queued | publishing | published | failed | cancelled
      status       TEXT NOT NULL DEFAULT 'queued',
      file_id      TEXT,
      media_token  TEXT NOT NULL UNIQUE,
      permalink    TEXT,
      attempts     INT NOT NULL DEFAULT 0,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      published_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value JSONB NOT NULL);
  `);
}

export const kvGet = async (key) => (await one('SELECT value FROM kv WHERE key=$1', [key]))?.value;
export const kvSet = (key, value) =>
  q('INSERT INTO kv VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [key, JSON.stringify(value)]);
export const kvDel = (key) => q('DELETE FROM kv WHERE key=$1', [key]);

export async function getSettings(userId) {
  await q('INSERT INTO settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  return one('SELECT * FROM settings WHERE user_id=$1', [userId]);
}
