// Run with node --test tests/entry.test.mjs. All data is ephemeral and local.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

const path = process.env.MD_HANDLER || new URL('../cloud-functions/api/md/[[default]].js', import.meta.url);
const source = readFileSync(path, 'utf8');
const blobImport = /import\s*\{\s*getStore\s*\}\s*from\s*['"]@edgeone\/pages-blob['"];?/;
const hex = n => randomBytes(n).toString('hex');

// Only replace the storage import. Exercise the same Request/Response code as production.
const mock = `
const stores = new Map();
function getStore({name}) {
  if (!stores.has(name)) stores.set(name, new Map());
  const store = stores.get(name);
  return {
    async get(k, {type}) {
      const data = store.get(k);
      if (data === undefined) return null;
      if (type === 'arrayBuffer') return data.slice(0);
      const text = new TextDecoder().decode(data);
      return type === 'text' ? text : JSON.parse(text);
    },
    async set(k, bytes) { store.set(k, bytes.slice(0)); },
    async setJSON(k, data) { store.set(k, new TextEncoder().encode(JSON.stringify(data)).buffer); },
    async list({prefix}) {
      return { blobs: [...store.keys()].filter(k => k.startsWith(prefix)).map(key => ({key})) };
    }
  };
}
`;

async function fixture() {
  assert.match(source, blobImport);
  const module = Buffer.from(source.replace(blobImport, mock)).toString('base64');
  const {onRequest} = await import('data:text/javascript;base64,' + module + '#' + hex(6));
  const config = {admin: hex(32), secret: hex(32)};
  const env = {MD_CONFIG: JSON.stringify(config)};
  const origin = 'https://example.invalid';
  const admin = {authorization: 'Bearer ' + config.admin};

  async function call(route, {headers, body, method} = {}) {
    const request = new Request(origin + '/api/md/' + route, {
      method: method || (body ? 'POST' : 'GET'),
      headers: {origin, ...headers},
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    return onRequest({request, env});
  }

  async function user(previous) {
    const body = {id: previous?.id, name: hex(8), code: hex(12)};
    const create = await call('admin/users', {headers: admin, body});
    assert.equal(create.status, 200);
    const {id} = await create.json();
    if (previous) assert.equal(id, previous.id);
    const login = await call('login', {body: {code: body.code}});
    assert.equal(login.status, 200);
    assert.equal((await login.json()).ok, true);
    noStore(login);
    const set = login.headers.get('set-cookie');
    for (const attr of ['Secure', 'HttpOnly', 'SameSite=Strict']) assert.ok(set.includes(attr));
    const headers = {cookie: set.split(';')[0]};
    return {id, get: route => call(route, {headers}), async save(value) {
      const html = await (await call('view', {headers})).text();
      const sid = html.match(/window\.MD_SESSION\s*=\s*"([^"]+)"/)?.[1];
      assert.ok(sid);
      const result = await call('prefs', {headers: {...headers, 'X-MD-Session': sid},
        body: {key: 'anniu.actions.20261224.v2', value}});
      assert.equal(result.status, 200);
    }};
  }

  async function publish() {
    const release = 'r20261225-' + hex(6);
    const manifest = {};
    const assets = {'quotes-00.bin': hex(20), 'cycle-00.bin': hex(20)};
    const files = {...assets, 'index.html': '<html><head><!--MD_SESSION--></head><body>table</body></html>',
      'guide.html': 'guide', 'quotes-01.bin': 'unlisted'};
    for (const [name, content] of Object.entries(files)) {
      const body = Buffer.from(content);
      const sha = createHash('sha256').update(body).digest('hex');
      const r = await call('admin/stage/' + release + '/' + name,
        {method: 'PUT', headers: {...admin, 'x-content-sha256': sha}, body});
      assert.equal(r.status, 200);
      if (name !== 'quotes-01.bin') manifest[name] = {sha, size: body.length};
    }
    const activation = await call('admin/activate', {headers: admin, body: {release, manifest}});
    assert.equal(activation.status, 200);
    return {release, assets};
  }
  return {user, publish};
}

function noStore(response) {
  const policy = response.headers.get('cache-control');
  assert.match(policy, /\bprivate\b/i);
  assert.match(policy, /\bno-store\b/i);
}

test('concurrent views and refresh preserve separate user preferences', async () => {
  const {publish, user} = await fixture();
  const {release} = await publish();
  const a = await user(), b = await user();
  const first = hex(12), second = hex(12);
  await Promise.all([a.save(first), b.save(second)]);
  for (let i = 0; i < 2; i++) {
    const results = await Promise.all([a.get('view'), b.get('view')]);
    for (const [index, response] of results.entries()) {
      assert.equal(response.status, 200);
      noStore(response);
      const html = await response.text();
      assert.ok(html.includes(release));
      assert.ok(html.includes(index === 0 ? first : second));
      assert.ok(!html.includes(index === 0 ? second : first));
    }
  }
});

test('same-day releases use separate manifests and return the correct bytes', async () => {
  const {publish, user} = await fixture();
  const a = await user();
  const one = await publish();
  assert.ok((await (await a.get('view')).text()).includes(one.release));
  const two = await publish();
  assert.ok((await (await a.get('view')).text()).includes(two.release));
  for (const {release, assets} of [two, one]) {
    const prefix = 'assets/' + release + '/';
    await Promise.all(Object.entries(assets).map(async ([name, value]) => {
      const response = await a.get(prefix + name);
      assert.equal(response.status, 200);
      noStore(response);
      assert.equal(await response.text(), value);
    }));
    assert.equal((await a.get(prefix + 'quotes-01.bin')).status, 404);
  }
});

test('rotating a login invalidates the previous session and preserves preferences', async () => {
  const {publish, user} = await fixture();
  const {release} = await publish();
  const old = await user(), saved = hex(12);
  await old.save(saved);
  const next = await user(old);
  assert.equal((await old.get('view')).status, 303);
  assert.equal((await old.get('assets/' + release + '/quotes-00.bin')).status, 401);
  const view = await next.get('view');
  assert.equal(view.status, 200);
  assert.ok((await view.text()).includes(saved));
});
