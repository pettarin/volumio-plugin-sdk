import { readFileSync } from 'node:fs';

export const STORE_URL = 'https://plugins.volumio.workers.dev';

const SIGN_IN_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';
const CUSTOM_TOKEN_URL = 'https://us-central1-myvolumio.cloudfunctions.net/api/v1/getCustomToken';

const fail = (method, path, status, detail) => Object.assign(new Error(`store ${method} ${path}: HTTP ${status}`), detail ? { detail } : {});

const bodyOf = async (response) => {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const SIGN_IN_CODES = ['INVALID_LOGIN_CREDENTIALS', 'INVALID_PASSWORD', 'EMAIL_NOT_FOUND', 'USER_DISABLED', 'TOO_MANY_ATTEMPTS_TRY_LATER', 'API_KEY_INVALID'];

const signInCode = async (response) => {
  const message = await response.json().then((body) => body?.error?.message, () => undefined);
  if (typeof message !== 'string') return undefined;
  if (message.startsWith('API key not valid')) return 'API_KEY_INVALID';
  const code = message.match(/^[A-Z_]+/)?.[0];
  return SIGN_IN_CODES.includes(code) ? code : undefined;
};

const messageOf = (body) => (typeof body === 'string' ? body : typeof body?.message === 'string' ? body.message : '');

export async function storeLogin({ apiKey, email, password, fetch = globalThis.fetch }) {
  const signIn = await fetch(`${SIGN_IN_URL}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  if (!signIn.ok) {
    const code = await signInCode(signIn);
    throw Object.assign(fail('POST', '/accounts:signInWithPassword', signIn.status), { status: signIn.status }, code ? { code } : {});
  }
  const { idToken } = await signIn.json();
  if (typeof idToken !== 'string' || !idToken) throw new Error('store login: no id token');
  const custom = await fetch(`${CUSTOM_TOKEN_URL}?idToken=${encodeURIComponent(idToken)}`);
  if (!custom.ok) throw fail('GET', '/api/v1/getCustomToken', custom.status);
  const body = (await custom.text()).trim();
  const token = body.length > 1 && body.startsWith('"') && body.endsWith('"') ? body.slice(1, -1) : body;
  if (!token || token.startsWith('Error:')) throw new Error('store login: no custom token');
  return token;
}

export async function storeSignIn({ url, email, password, fetch = globalThis.fetch }) {
  const response = await fetch(`${url}/pluginsv2/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) {
    const message = await response.json().catch(() => null);
    throw Object.assign(typeof message === 'string' && message ? new Error(message) : fail('POST', '/pluginsv2/login', response.status), { status: response.status });
  }
  const token = (await bodyOf(response))?.token;
  if (typeof token !== 'string' || !token) throw new Error('store login: no token');
  return token;
}

export function storeClient({ token, url = STORE_URL, fetch = globalThis.fetch }) {
  const call = async (method, path, init = {}) => {
    const response = await fetch(`${url}${path}`, { method, ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
    if (!response.ok && response.status !== 404) throw fail(method, path, response.status, messageOf(await bodyOf(response)));
    return response;
  };
  const send = async (method, path, init) => {
    const response = await call(method, path, init);
    if (!response.ok) throw fail(method, path, response.status, messageOf(await bodyOf(response)));
    return bodyOf(response);
  };
  return {
    async getPlugin(id) {
      const response = await call('GET', `/pluginsv2/plugin/${encodeURIComponent(id)}`);
      return response.ok ? response.json() : null;
    },
    upload(zipPath, fileName) {
      const body = new FormData();
      body.append('plugin', new Blob([readFileSync(zipPath)]), fileName);
      return send('POST', '/pluginsv2/plugin/upload/', { body });
    },
    post(record) {
      return send('POST', '/pluginsv2/plugin', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record) });
    },
  };
}
