import { spawn } from 'node:child_process';

const children = new Set();
export const killChildren = () => children.forEach((c) => c.kill('SIGKILL'));

/** Dasturni shell'siz ishga tushiradi (buyruq in'ektsiyasi mumkin emas). */
export function run(cmd, args, { cwd, timeoutMs = 60 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(p);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out = (out + d).slice(-30_000_000); });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    const done = () => { clearTimeout(timer); children.delete(p); };
    p.on('error', (e) => { done(); reject(e); });
    p.on('close', (code, signal) => {
      done();
      if (code === 0) resolve(out);
      else reject(Object.assign(new Error(`${cmd} xatosi (${signal || code}): ${err.slice(-1500)}`), { stderr: err }));
    });
  });
}
