// Official Codex stores and refreshes its own ChatGPT session.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ProviderError } from './errors.mjs';

const helper = fileURLToPath(new URL('./codex_session.py', import.meta.url));
const macBinary = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

function request(input, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile('python3', ['-B', helper], { signal, timeout: 125000, maxBuffer: 1000000 }, (err, stdout) => {
      if (err) return reject(signal?.aborted ? signal.reason : new ProviderError('codex_unavailable', 'Check the local Codex installation, ChatGPT sign-in and model access.', {retryable: true}));
      try { resolve(JSON.parse(stdout)); } catch { reject(new ProviderError('codex_protocol', 'Codex returned an unreadable reply.')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

export function createCodexProvider() {
  let login = null, error = null, cached = null, expires = 0;
  async function info() {
    if (!cached || Date.now() >= expires) {
      expires = Date.now() + 12000;
      cached = request({op:'status'}, AbortSignal.timeout(10000)).catch(e => { cached = null; throw e; });
    }
    return cached;
  }
  return {
    id: 'codex', concurrency: 2,
    async status() {
      const base = {id:'codex', name:'ChatGPT · Codex', route:'official-codex-app-server', signIn:{state:login ? 'pending' : 'idle', authUrl:null, error}};
      try { const {auth} = await info(); return {...base, connected:auth === 'chatgpt'}; }
      catch (e) { return {...base, connected:false, unavailable:{code:'codex_unavailable', message:e.message}}; }
    },
    async listModels() {
      const {models} = await info();
      return models.map(id => ({id, name:id}));
    },
    async check() {
      cached = null;
      const current = await this.status();
      return current.connected ? {ok:true} : {ok:false, error:current.unavailable ?? {message:'Sign into ChatGPT in Codex.'}};
    },
    async complete({model,system,messages,signal}) {
      const {text} = await request({op:'complete',model,system,messages},signal);
      return {text,meta:{model}};
    },
    async startSignIn() {
      if (login) return {state:'pending',authUrl:null};
      error = null;
      const child = spawn(existsSync(macBinary) ? macBinary : 'codex', ['login'], {stdio:'ignore'});
      login = child;
      const clear = () => { if (login === child) login = null; cached = null; };
      child.once('exit', clear);
      await new Promise((resolve,reject) => {
        child.once('spawn',resolve);
        child.once('error',() => { clear(); error = {message:'Install Codex to sign in.'}; reject(new ProviderError('codex_unavailable',error.message)); });
      });
      return {state:'pending',authUrl:null};
    },
    async cancelSignIn() { login?.kill(); }
  };
}
