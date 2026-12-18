import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STORE_URL, storeClient, storeLogin, storeSignIn } from '../src/store.js';

const SIGN_IN = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=K';
const CUSTOM_TOKEN = 'https://us-central1-myvolumio.cloudfunctions.net/api/v1/getCustomToken?idToken=ID';

const fakeFetch = (answers) => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    const answer = answers[url];
    const { status = 200, body = '' } = typeof answer === 'function' ? answer(init) : (answer ?? { status: 404 });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    };
  };
  return { fetch, calls };
};

test('storeLogin signs in, then trades the id token for a custom token', async () => {
  const { fetch, calls } = fakeFetch({
    [SIGN_IN]: { body: { idToken: 'ID' } },
    [CUSTOM_TOKEN]: { body: 'CUSTOM' },
  });
  const token = await storeLogin({ apiKey: 'K', email: 'e@x.io', password: 'secret', fetch });
  assert.equal(token, 'CUSTOM');
  assert.equal(calls[0].url, SIGN_IN);
  assert.deepEqual(JSON.parse(calls[0].init.body), { email: 'e@x.io', password: 'secret', returnSecureToken: true });
  assert.equal(calls[1].url, CUSTOM_TOKEN);
});

test('storeLogin errors never carry the password or a token', async () => {
  const signInFails = fakeFetch({ [SIGN_IN]: { status: 400, body: { error: 'secret ID' } } });
  await assert.rejects(storeLogin({ apiKey: 'K', email: 'e@x.io', password: 'secret', fetch: signInFails.fetch }), (error) => {
    assert.doesNotMatch(String(error), /secret|ID/);
    return true;
  });
  const tradeFails = fakeFetch({ [SIGN_IN]: { body: { idToken: 'ID' } }, [CUSTOM_TOKEN]: { status: 500 } });
  await assert.rejects(storeLogin({ apiKey: 'K', email: 'e@x.io', password: 'secret', fetch: tradeFails.fetch }), (error) => {
    assert.doesNotMatch(String(error), /secret|ID|key=/);
    return true;
  });
});

test('getPlugin returns null on 404 and throws on 500', async () => {
  const missing = fakeFetch({});
  assert.equal(await storeClient({ token: 'T', fetch: missing.fetch }).getPlugin('p'), null);
  const broken = fakeFetch({ [`${STORE_URL}/pluginsv2/plugin/p`]: { status: 500 } });
  await assert.rejects(storeClient({ token: 'T', fetch: broken.fetch }).getPlugin('p'), /store GET \/pluginsv2\/plugin\/p: HTTP 500/);
});

test('getPlugin returns the record with the bearer token', async () => {
  const { fetch, calls } = fakeFetch({ [`${STORE_URL}/pluginsv2/plugin/p`]: { body: { id: 'p' } } });
  assert.deepEqual(await storeClient({ token: 'T', fetch }).getPlugin('p'), { id: 'p' });
  assert.equal(calls[0].init.headers.Authorization, 'Bearer T');
});

test('upload sends one multipart field "plugin" named after fileName, with the bearer token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-'));
  try {
    const zip = join(dir, 'a.zip');
    writeFileSync(zip, 'zipbytes');
    const { fetch, calls } = fakeFetch({ [`${STORE_URL}/pluginsv2/plugin/upload/`]: { status: 200 } });
    await storeClient({ token: 'T', fetch }).upload(zip, 'u.zip');
    const { init } = calls[0];
    assert.equal(init.method, 'POST');
    assert.ok(init.body instanceof FormData);
    assert.equal(init.body.get('plugin').name, 'u.zip');
    assert.equal(await init.body.get('plugin').text(), 'zipbytes');
    assert.equal(init.headers.Authorization, 'Bearer T');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('post sends the record as JSON', async () => {
  const { fetch, calls } = fakeFetch({ [`${STORE_URL}/pluginsv2/plugin`]: { status: 200 } });
  await storeClient({ token: 'T', fetch }).post({ id: 'p' });
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), { id: 'p' });
});

test('a failing post throws a fixed message', async () => {
  const { fetch } = fakeFetch({ [`${STORE_URL}/pluginsv2/plugin`]: { status: 403, body: 'T leaked' } });
  await assert.rejects(storeClient({ token: 'T', fetch }).post({}), (error) => {
    assert.equal(error.message, 'store POST /pluginsv2/plugin: HTTP 403');
    return true;
  });
});

test('storeLogin refuses a sign-in answer without an id token', async () => {
  const { fetch, calls } = fakeFetch({ [SIGN_IN]: { body: {} } });
  await assert.rejects(storeLogin({ apiKey: 'K', email: 'e@x.io', password: 'secret', fetch }), { message: 'store login: no id token' });
  assert.equal(calls.length, 1);
});

test('storeLogin refuses an empty custom token or an error body sent with HTTP 200', async () => {
  for (const body of ['', '  \n', '""', 'Error: could not handle the request']) {
    const { fetch } = fakeFetch({ [SIGN_IN]: { body: { idToken: 'ID' } }, [CUSTOM_TOKEN]: { body } });
    await assert.rejects(storeLogin({ apiKey: 'K', email: 'e@x.io', password: 'secret', fetch }), { message: 'store login: no custom token' });
  }
});

test('storeLogin trims the custom token and strips one pair of double quotes', async () => {
  for (const [body, token] of [['"TOKEN"', 'TOKEN'], ['  TOKEN\n', 'TOKEN']]) {
    const { fetch } = fakeFetch({ [SIGN_IN]: { body: { idToken: 'ID' } }, [CUSTOM_TOKEN]: { body } });
    assert.equal(await storeLogin({ apiKey: 'K', email: 'e@x.io', password: 'secret', fetch }), token);
  }
});

test('upload and post return what the store answers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-'));
  try {
    const zip = join(dir, 'a.zip');
    writeFileSync(zip, 'zipbytes');
    const { fetch } = fakeFetch({ [`${STORE_URL}/pluginsv2/plugin/upload/`]: { body: { pr: 'https://github.com/example/plugins/pull/7' } }, [`${STORE_URL}/pluginsv2/plugin`]: { body: true } });
    const client = storeClient({ token: 'T', fetch });
    assert.deepEqual(await client.upload(zip, 'u.zip'), { pr: 'https://github.com/example/plugins/pull/7' });
    assert.equal(await client.post({}), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a refusal keeps the fixed message and carries the store message in detail', async () => {
  for (const [body, detail] of [[JSON.stringify('no email please'), 'no email please'], [{ message: 'too old' }, 'too old'], ['plain refusal', 'plain refusal'], ['', undefined], [{}, undefined]]) {
    const { fetch } = fakeFetch({ [`${STORE_URL}/pluginsv2/plugin`]: { status: 400, body } });
    await assert.rejects(storeClient({ token: 'T', fetch }).post({}), (error) => {
      assert.equal(error.message, 'store POST /pluginsv2/plugin: HTTP 400');
      assert.equal(error.detail, detail);
      return true;
    });
  }
});

test('a failed sign-in carries the Identity Toolkit code and its status, never the body', async () => {
  const cases = [
    [400, 'INVALID_LOGIN_CREDENTIALS', 'INVALID_LOGIN_CREDENTIALS'],
    [400, 'INVALID_PASSWORD', 'INVALID_PASSWORD'],
    [400, 'EMAIL_NOT_FOUND', 'EMAIL_NOT_FOUND'],
    [400, 'USER_DISABLED', 'USER_DISABLED'],
    [400, 'TOO_MANY_ATTEMPTS_TRY_LATER : Access to this account has been temporarily disabled MARKER', 'TOO_MANY_ATTEMPTS_TRY_LATER'],
    [400, 'API key not valid. Please pass a valid API key. MARKER', 'API_KEY_INVALID'],
    [400, 'API_KEY_INVALID', 'API_KEY_INVALID'],
    [400, 'INVALID_PASSWORDS MARKER', undefined],
    [400, 'SOMETHING_ELSE MARKER', undefined],
    [403, 'Requests from this referer are blocked. MARKER', undefined],
  ];
  for (const [status, message, code] of cases) {
    const { fetch } = fakeFetch({ [SIGN_IN]: { status, body: { error: { code: status, message } } } });
    await assert.rejects(storeLogin({ apiKey: 'K', email: 'e@x.io', password: 'secret', fetch }), (error) => {
      assert.equal(error.message, `store POST /accounts:signInWithPassword: HTTP ${status}`);
      assert.equal(error.code, code, message);
      assert.equal(error.status, status);
      assert.doesNotMatch(`${String(error)} ${JSON.stringify(error)}`, /MARKER|secret/);
      return true;
    });
  }
  const notJson = fakeFetch({ [SIGN_IN]: { status: 400, body: 'MARKER' } });
  await assert.rejects(storeLogin({ apiKey: 'K', email: 'e@x.io', password: 'secret', fetch: notJson.fetch }), (error) => {
    assert.equal(error.code, undefined);
    return true;
  });
});

test('storeSignIn posts the credentials as JSON to the store and returns the token', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push([url, init]);
    return new Response(JSON.stringify({ token: 'TOKEN' }));
  };
  assert.equal(await storeSignIn({ url: 'http://store.test', email: 'e@x.io', password: 'secret', fetch }), 'TOKEN');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'http://store.test/pluginsv2/login');
  assert.equal(calls[0][1].method, 'POST');
  assert.deepEqual(calls[0][1].headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(calls[0][1].body), { email: 'e@x.io', password: 'secret' });
});

test('storeSignIn throws the store message with the status, or the HTTP text without one', async () => {
  const answer = (status, body) => storeSignIn({ url: 'http://store.test', email: 'e', password: 'p', fetch: async () => new Response(body, { status }) });
  await assert.rejects(answer(401, JSON.stringify('MyVolumio did not answer')), { message: 'MyVolumio did not answer', status: 401 });
  await assert.rejects(answer(502, ''), { message: 'store POST /pluginsv2/login: HTTP 502', status: 502 });
});

test('storeSignIn throws the HTTP text when the error body is not a JSON string', async () => {
  const answer = (status, body) => storeSignIn({ url: 'http://store.test', email: 'e', password: 'p', fetch: async () => new Response(body, { status }) });
  await assert.rejects(answer(404, '<!DOCTYPE html><html><body><h1>Not Found</h1></body></html>'), { message: 'store POST /pluginsv2/login: HTTP 404', status: 404 });
  await assert.rejects(answer(500, 'Internal Server Error'), { message: 'store POST /pluginsv2/login: HTTP 500', status: 500 });
  await assert.rejects(answer(500, JSON.stringify({ message: 'internal' })), { message: 'store POST /pluginsv2/login: HTTP 500', status: 500 });
  await assert.rejects(answer(502, JSON.stringify('')), { message: 'store POST /pluginsv2/login: HTTP 502', status: 502 });
  await assert.rejects(answer(502, JSON.stringify(5)), { message: 'store POST /pluginsv2/login: HTTP 502', status: 502 });
});

test('storeSignIn refuses an answer without a token', async () => {
  for (const body of [{}, { token: '' }, { token: 5 }, null, 'TOKEN', 5, []]) {
    await assert.rejects(storeSignIn({ url: 'http://store.test', email: 'e', password: 'p', fetch: async () => new Response(JSON.stringify(body)) }), { message: 'store login: no token' });
  }
});
