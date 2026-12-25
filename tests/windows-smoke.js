// Runs the real Autotuner.exe on Windows, plays a slightly flat C into a pretend
// microphone, and checks what the window says. Usage: node windows-smoke.js <exe> <outdir>
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pluck, detune } from './synth.js';
import { getStrings } from '../web/tunings.js';

const [exe, out] = process.argv.slice(2).map((p) => resolve(p));
mkdirSync(out, { recursive: true });

const samples = pluck(detune(getStrings('ukulele', 'standard')[1].freq, -18), { seconds: 6, decay: 6 });
const wav = Buffer.alloc(44 + samples.length * 2);
wav.write('RIFF', 0);
wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(48000, 24);
wav.writeUInt32LE(96000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(samples.length * 2, 40);
samples.forEach((v, i) => wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
const wavPath = join(out, 'flat-c.wav');
writeFileSync(wavPath, wav);

// Test machines run as administrator, where WebView2 only takes extra options from policy.
execFileSync('reg', ['add', 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments', '/v', 'Autotuner.exe', '/t', 'REG_SZ', '/f', '/d',
  `--remote-debugging-port=9333 --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=${wavPath}`]);

const app = spawn(exe, [], { stdio: 'inherit' });

try {
  let page;
  for (let i = 0; i < 100 && !page && app.exitCode === null; i++) {
    await wait(500);
    const tabs = await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).catch(() => []);
    page = tabs.find((t) => t.url.includes('127.0.0.1:47411'));
  }
  if (!page) {
    const probe = (url) => fetch(url).then(async (r) => `${r.status} ${(await r.text()).slice(0, 300)}`).catch((e) => `${e.cause?.code ?? e}`);
    console.log('exit code:', app.exitCode);
    console.log('app server:', await probe('http://127.0.0.1:47411/'));
    console.log('debugger:', await probe('http://127.0.0.1:9333/json'));
    throw new Error('the window never loaded the app');
  }

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => Object.assign(socket, { onopen: ok, onerror: no }));
  let id = 0;
  const call = (method, params = {}) => new Promise((done) => {
    const mine = ++id;
    const read = ({ data }) => {
      const reply = JSON.parse(data);
      if (reply.id !== mine) return;
      socket.removeEventListener('message', read);
      done(reply.result);
    };
    socket.addEventListener('message', read);
    socket.send(JSON.stringify({ id: mine, method, params }));
  });
  const page$ = async (expression) => (await call('Runtime.evaluate', { expression, returnByValue: true })).result.value;

  let text = '';
  for (let i = 0; i < 40 && !text.includes('Too low'); i++) {
    await wait(500);
    text = await page$(`document.getElementById('stage')?.innerText ?? ''`);
    if (text.includes('Click anywhere')) {
      console.log('Needed a click to start');
      for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x: 300, y: 300, button: 'left', clickCount: 1 });
    }
  }
  console.log(text);
  console.log('Microphones:', await page$(`[...document.getElementById('mic').options].map((o) => o.text).join(', ')`));
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(out, 'page.png'), Buffer.from(shot.data, 'base64'));
  if (!/^C$/m.test(text) || !text.includes('Too low') || !/1[78] cents flat/.test(text)) throw new Error('unexpected reading');
  // Left running for a moment so the workflow can photograph the real window.
  if (process.env.HOLD) await wait(Number(process.env.HOLD));
} finally {
  app.kill();
}
process.exit(0);
