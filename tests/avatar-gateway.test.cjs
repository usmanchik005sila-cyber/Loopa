const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

test('avatar gateway checks session and permission before fetching a private photo', async () => {
  const source = readFileSync('supabase/functions/loopa-avatar/index.js', 'utf8').replace(/^import.*\n/, '');
  const account = '00000000-0000-4000-8000-000000000511';
  let handler;
  let block = false;
  let photoExists = true;
  let downloads = 0, lookups = 0;
  vm.runInNewContext(source, {
    URL, Response,
    Deno: { serve: fn => { handler = fn; }, env: { get: name => name } },
    createClient: (_url, key) => key === 'SUPABASE_ANON_KEY' ? {
      auth: { getUser: async token => token === 'local-fixture' ? { data: { user: { id: account } } } : { error: true } },
      rpc: async (_name, params) => ({ data: params.p_owner === account && !block }),
    } : { storage: { from: () => ({ download: async () => {
      downloads++;
      return photoExists ? { data: new Blob(['test image']) } : { error: true };
    }, info: async () => {
      lookups++;
      return photoExists ? { data: { size: 4 } } : { error: { statusCode: '404' } };
    } }) } },
  });
  const request = (token, path = account + '/telegram-avatar.jpg', method = 'GET', origin = 'https://loopacinema.ru') => handler(new Request(
    'https://fixture.example/avatar?' + new URLSearchParams({path}), {
      method, headers: { Origin: origin, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    }));
  assert.equal((await request()).status, 401);
  assert.equal((await request('invalid-fixture')).status, 401);
  assert.equal((await request('expired-fixture')).status, 401);
  assert.equal((await request('local-fixture', account + '/avatar.gif')).status, 404);
  assert.equal((await request('local-fixture', 'not-an-avatar')).status, 404);
  assert.equal(downloads, 0);
  let response = await request('local-fixture');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(response.headers.get('Content-Type'), 'image/jpeg');
  assert.equal((await request('local-fixture', undefined, 'HEAD')).status, 204);
  assert.equal(lookups, 1);
  assert.equal(downloads, 1);
  block = true;
  assert.equal((await request('local-fixture', undefined, 'HEAD')).status, 404);
  assert.equal(lookups, 1);
  response = await request('local-fixture');
  assert.equal(response.status, 404);
  assert.equal(downloads, 1);
  block = false;
  photoExists = false;
  assert.equal((await request('local-fixture', undefined, 'HEAD')).status, 404);
  assert.equal(lookups, 2);
  assert.equal((await request('local-fixture')).status, 404);
  assert.equal(downloads, 2);
  const preflight = await request(undefined, undefined, 'OPTIONS', 'https://app.loopacinema.ru');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://app.loopacinema.ru');
  assert.equal((await request(undefined, undefined, 'GET', 'https://app.loopacinema.ru')).status, 401);
  assert.equal((await request('local-fixture', undefined, 'GET', 'https://app.loopacinema.ru.invalid')).status, 403);
});
