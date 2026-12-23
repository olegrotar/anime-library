import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { emptyLibrary, normalizeItem, normalizeLibrary, putItem, removeItem } from '../js/library.js';
import { applyEdit, editedIds, sameLibrary } from '../js/merge.js';
import { applyImport, planImport, undoImport } from '../js/shikimori.js';
import { createDrive } from '../js/drive.js';
import { createSync, readFile } from '../js/sync.js';
import { createFakeDrive } from './fake-drive.js';

const real = globalThis.fetch;
let clock;
let fake;
beforeEach(() => {
  clock = new Date(2026, 11, 23, 12).getTime();
  fake = createFakeDrive({ now: () => clock });
  globalThis.fetch = fake.fetch;
});
afterEach(() => { globalThis.fetch = real; });

const item = (id, x = {}) => normalizeItem({ id, title: id, total: 12, createdAt: 1, updatedAt: 10, checkedAt: 5, ...x });
const many = (n, from = 0) => Array.from({ length: n }, (_, i) => item(`a${from + i}`));

function device(items = []) {
  const d = { lib: normalizeLibrary({ version: 1, items }), memory: null, token: 'good', full: false, states: [], key: { key: '', at: 0 } };
  d.open = () => {
    d.sync = createSync({
      getLibrary: () => d.lib,
      commit: (next) => { if (d.full) return false; d.lib = normalizeLibrary(JSON.parse(JSON.stringify(next))); return true; },
      load: () => d.memory, save: (x) => { d.memory = x && JSON.parse(JSON.stringify(x)); },
      auth: { token: () => d.token, forget: () => { d.token = ''; } },
      connect: (token) => createDrive(token, 'https://drive.test'),
      onState: (s) => d.states.push(s.kind), now: () => clock,
      keys: { load: () => d.key, save: (x) => { d.key = x; } },
    });
  };
  d.user = (next) => { const ids = editedIds(d.lib, next); d.lib = next; d.sync.changed(ids); };
  d.edit = (id, change, at = clock) => { const x = d.lib.items.find((o) => o.id === id); d.user(putItem(d.lib, applyEdit(d.lib, x, { ...x, ...change }, at))); };
  d.get = (id) => d.lib.items.find((x) => x.id === id);
  d.open();
  return d;
}
const onDrive = () => readFile(fake.main().content);
async function pair(items = many(3)) {
  const pc = device(items);
  await pc.sync.connect();
  const phone = device();
  await phone.sync.connect();
  clock += 1000;
  return [pc, phone];
}

test('первое подключение: пустой Диск получает список, пустое устройство скачивает', async () => {
  const pc = device(many(3));
  assert.deepEqual(await pc.sync.connect(), { kind: 'sent', total: 3 });
  assert.equal(pc.memory.account, 'anime.fan@example.com');
  const phone = device();
  assert.deepEqual(await phone.sync.connect(), { kind: 'got', total: 3 });
  assert.ok(sameLibrary(phone.lib, pc.lib));
  const same = device(many(3));
  assert.equal((await same.sync.connect()).kind, 'joined');
});

test('первое подключение с двумя списками ничего не меняет до ответа', async () => {
  await device(many(4)).sync.connect();
  const before = fake.main().content;
  const phone = device(many(3, 2));
  const ask = await phone.sync.connect();
  assert.deepEqual([ask.kind, ask.mine, ask.remote, ask.both, ask.merged, ask.onlyMine], ['choice', 3, 4, 2, 5, 1]);
  assert.deepEqual([phone.lib.items.length, phone.memory, fake.main().content], [3, null, before]);
  await ask.merge();
  assert.deepEqual([phone.lib.items.length, onDrive().items.length], [5, 5]);
  assert.deepEqual(fake.byRole('backup').map((x) => [x.appProperties.reason, JSON.parse(x.content).items.length]), [['merge', 4]]);
  const third = device([item('z')]);
  await (await third.sync.connect()).take();
  assert.deepEqual([third.lib.items.length, onDrive().items.length], [5, 5]);
});

test('правка доходит до другого устройства, без изменений файл не читается и не пишется', async () => {
  const [pc, phone] = await pair();
  pc.edit('a1', { score: 9 });
  assert.equal(pc.sync.state().pending, 1);
  assert.ok(await pc.sync.sync());
  assert.equal(pc.sync.state().pending, 0);
  await phone.sync.sync();
  assert.equal(phone.get('a1').score, 9);
  fake.log.length = 0;
  await phone.sync.sync();
  assert.deepEqual(fake.log, [`GET /drive/v3/files/${fake.main().id}`, 'GET /drive/v3/files']);
});

test('правки без сети ждут и потом объединяются', async () => {
  const [pc, phone] = await pair();
  fake.hooks.before = () => { throw new TypeError('нет сети'); };
  phone.edit('a0', { watched: 5, status: 'watching' });
  assert.equal(await phone.sync.sync(), false);
  assert.deepEqual([phone.sync.state().kind, phone.sync.state().pending], ['wait', 1]);
  fake.hooks.before = null;
  pc.edit('a0', { score: 7 });
  await pc.sync.sync();
  phone.open(); // Приложение закрыли и открыли снова.
  await phone.sync.sync();
  await pc.sync.sync();
  for (const d of [pc, phone]) assert.deepEqual([d.get('a0').score, d.get('a0').watched], [7, 5]);
});

test('доступ кончился: правки целы, после входа уходят', async () => {
  const [pc] = await pair();
  pc.edit('a0', { score: 4 });
  pc.token = 'old';
  assert.equal(await pc.sync.sync(), false);
  assert.deepEqual([pc.sync.state().kind, pc.token, pc.sync.state().pending], ['login', '', 1]);
  assert.equal(await pc.sync.sync(), false);
  pc.token = 'good';
  assert.ok(await pc.sync.sync(true));
  assert.equal(onDrive().items.find((x) => x.id === 'a0').score, 4);
});

test('вошли в другой аккаунт: ничего не отправляется', async () => {
  const [pc] = await pair();
  pc.memory.account = 'other@example.com';
  const { content } = fake.main();
  pc.edit('a0', { score: 4 });
  assert.equal(await pc.sync.sync(true), false);
  assert.deepEqual([pc.sync.state().kind, pc.token, fake.main().content], ['account', '', content]);
});

// Второе устройство успевает записать в указанный момент работы первого.
const between = (when, match, work) => {
  let done = false;
  fake.hooks[when] = async (request) => {
    if (done || !match(request)) return;
    done = true;
    await work();
  };
};
const isWrite = (r) => r.method === 'PATCH' && r.url.includes('/upload/');
const isRead = (r) => r.url.includes('alt=media');

test('одновременная запись: перед записью, вплотную к ней и сразу после', async () => {
  for (const [when, match] of [['after', isRead], ['before', isWrite], ['after', isWrite]]) {
    fake = createFakeDrive({ now: () => clock });
    globalThis.fetch = fake.fetch;
    const [pc, phone] = await pair();
    pc.edit('a0', { score: 8 });
    phone.edit('a1', { note: 'с телефона' });
    phone.edit('a0', { watched: 3, status: 'watching' });
    between(when, match, () => phone.sync.sync());
    await pc.sync.sync();
    fake.hooks.before = fake.hooks.after = null;
    await phone.sync.sync();
    await pc.sync.sync();
    await phone.sync.sync();
    for (const d of [pc.lib, phone.lib, onDrive()]) {
      const x = d.items.find((o) => o.id === 'a0');
      assert.deepEqual([x.score, x.watched, d.items.find((o) => o.id === 'a1').note], [8, 3, 'с телефона'], `${when} ${match.name}`);
    }
  }
});

test('правка во время обмена не теряется и уходит следом', async () => {
  const [pc] = await pair();
  pc.edit('a0', { score: 8 });
  between('before', isWrite, async () => pc.edit('a2', { score: 5 }));
  assert.ok(await pc.sync.sync());
  assert.equal(onDrive().items.find((x) => x.id === 'a2').score, 5);
  assert.equal(pc.sync.state().pending, 0);
});

test('обрыв на любом запросе не портит ни один список', async () => {
  for (let stop = 1; stop < 14; stop += 1) {
    for (const lateReply of [false, true]) { // Запрос не дошёл или дошёл, но ответ потерялся.
      fake = createFakeDrive({ now: () => clock });
      globalThis.fetch = fake.fetch;
      const [pc, phone] = await pair(many(20));
      phone.edit('a1', { score: 6 });
      await phone.sync.sync();
      pc.edit('a0', { score: 8 });
      let left = stop;
      fake.hooks[lateReply ? 'after' : 'before'] = () => { left -= 1; if (left <= 0) throw new TypeError('обрыв'); };
      await pc.sync.sync();
      assert.equal(pc.lib.items.length, 20);
      assert.equal(onDrive().items.length, 20);
      assert.equal(pc.get('a0').score, 8);
      fake.hooks.before = fake.hooks.after = null;
      await pc.sync.sync();
      assert.deepEqual(['a0', 'a1'].map((id) => onDrive().items.find((x) => x.id === id).score), [8, 6]);
    }
  }
});

test('на устройстве нет места: на Диск ничего не пишется', async () => {
  const [pc, phone] = await pair();
  phone.edit('a1', { score: 6 });
  await phone.sync.sync();
  const { content } = fake.main();
  pc.edit('a0', { score: 8 });
  pc.full = true;
  assert.equal(await pc.sync.sync(), false);
  assert.deepEqual([pc.sync.state().kind, fake.main().content], ['local', content]);
});

test('повреждённый, чужой и более новый файл не перезаписывается', async () => {
  for (const [bad, kind] of [['', 'broken'], ['{"version":1,"items":[{"id"', 'broken'], ['{"version":1,"items":[null]}', 'broken'], ['{"a":1}', 'broken'], ['{"version":2,"items":[]}', 'newer']]) {
    fake = createFakeDrive({ now: () => clock });
    globalThis.fetch = fake.fetch;
    const [pc] = await pair();
    Object.assign(fake.main(), { content: bad, headRevisionId: 'x' });
    pc.edit('a0', { score: 8 });
    assert.equal(await pc.sync.sync(), false);
    assert.deepEqual([pc.sync.state().kind, fake.main().content, pc.lib.items.length], [kind, bad, 3]);
    assert.equal(await pc.sync.rewrite(), kind === 'broken');
    if (kind === 'broken') {
      assert.equal(onDrive().items.length, 3);
      assert.equal(fake.byRole('broken')[0].content, bad);
    } else assert.equal(fake.main().content, bad);
  }
});

test('файл пропал: без согласия не создаётся, второе устройство находит новый', async () => {
  const [pc, phone] = await pair();
  fake.main().trashed = true;
  phone.edit('a1', { score: 6 });
  assert.equal(await pc.sync.sync(), false);
  assert.deepEqual([pc.sync.state().kind, fake.main()], ['missing', undefined]);
  assert.ok(await pc.sync.recreate());
  assert.equal(onDrive().items.length, 3);
  assert.ok(await phone.sync.sync());
  assert.equal(phone.memory.fileId, fake.main().id);
  assert.equal(onDrive().items.find((x) => x.id === 'a1').score, 6);
});

test('два устройства подключились одновременно: файлы сливаются в один', async () => {
  const pc = device(many(3));
  const phone = device(many(3, 10));
  between('before', (r) => r.method === 'POST' && r.url.includes('/upload/'), () => phone.sync.connect());
  await pc.sync.connect();
  fake.hooks.before = null;
  pc.open(); await pc.sync.sync();
  phone.open(); await phone.sync.sync();
  await pc.sync.sync();
  assert.deepEqual([fake.byRole('main').length, pc.lib.items.length, phone.lib.items.length], [1, 6, 6]);
});

test('копии: одна в день, перед пропажей многих записей, хранятся последние 14', async () => {
  const [pc, phone] = await pair(many(30));
  for (const score of [1, 2, 3]) { pc.edit('a0', { score }); await pc.sync.sync(); }
  phone.edit('a1', { score: 4 });
  await phone.sync.sync();
  const reasons = () => fake.byRole('backup').map((x) => x.appProperties.reason);
  assert.deepEqual(reasons(), ['day']);
  let next = pc.lib;
  for (let i = 5; i < 20; i += 1) next = removeItem(next, `a${i}`, clock);
  pc.user(next);
  await pc.sync.sync();
  assert.deepEqual(reasons(), ['day', 'many']);
  assert.equal(JSON.parse(fake.byRole('backup')[1].content).items.length, 30);
  for (let i = 0; i < 20; i += 1) { clock += 86_400_000; pc.edit('a0', { score: 1 + (i % 9) }); await pc.sync.sync(); }
  assert.equal(fake.byRole('backup').length, 14);
});

test('не удалось сделать копию — файл не меняется', async () => {
  const [pc] = await pair();
  const { content } = fake.main();
  fake.hooks.before = (r) => (r.url.includes('/copy') ? fake.error(403, 'storageQuotaExceeded') : null);
  pc.edit('a0', { score: 8 });
  assert.equal(await pc.sync.sync(), false);
  assert.deepEqual([pc.sync.state().kind, fake.main().content], ['full', content]);
});

test('восстановление действует на все устройства, текущий список сохраняется копией', async () => {
  const [pc, phone] = await pair(many(5));
  pc.edit('a0', { score: 8 });
  await pc.sync.sync(); // Копия дня: пять записей без оценки.
  pc.user(removeItem(pc.lib, 'a4', clock));
  await pc.sync.sync();
  clock += 5000;
  const [copy] = await phone.sync.copies();
  const seen = await phone.sync.readCopy(copy.id);
  assert.equal(seen.total, 5);
  phone.edit('a2', { note: 'ещё не ушло' });
  assert.ok(await phone.sync.restore(seen.copy));
  await pc.sync.sync();
  for (const d of [pc, phone]) assert.deepEqual([d.lib.items.length, d.get('a0').score, d.get('a2').note], [5, 0, '']);
  const last = (await pc.sync.copies()).find((x) => x.reason === 'restore');
  assert.deepEqual([last.count, readFile(fake.files.get(last.id).content).items.find((x) => x.id === 'a2').note], [4, 'ещё не ушло']);
});

test('отмена импорта на одном устройстве, пока записи есть на другом', async () => {
  const entries = [1, 2].map((n) => ({ shikimoriId: n, title: `A${n}`, type: 'tv', total: 12, status: 'completed', watched: 12, updatedAt: 5, createdAt: 4 }));
  const found = new Map(entries.map((x) => [x.shikimoriId, { choice: { title: x.title, total: 12, tmdb: { kind: 'tv', id: x.shikimoriId, season: 1 } } }]));
  const pc = device(many(1));
  pc.lib = applyImport(pc.lib, planImport(pc.lib, entries, found, clock), new Set(), clock);
  await pc.sync.connect();
  const phone = device();
  await phone.sync.connect();
  assert.equal(phone.lib.items.length, 3);
  clock += 1000;
  pc.user(undoImport(pc.lib));
  await pc.sync.sync();
  phone.edit('a0', { score: 5 });
  await phone.sync.sync();
  await pc.sync.sync();
  for (const l of [pc.lib, phone.lib, onDrive()]) assert.deepEqual([l.items.length, l.lastImport], [1, null]);
});

test('отключение оставляет оба списка', async () => {
  const [pc] = await pair();
  pc.sync.disconnect();
  pc.edit('a0', { score: 8 });
  assert.equal(await pc.sync.sync(), false);
  assert.deepEqual([pc.memory, pc.token, pc.lib.items.length, onDrive().items.length], [null, '', 3, 3]);
  assert.equal(emptyLibrary().items.length, 0);
});

const keyOnDrive = () => fake.byRole('key').map((x) => JSON.parse(x.content));

test('ключ TMDB приходит на новое устройство и не попадает в список', async () => {
  const pc = device(many(3));
  pc.key = { key: 'secret-one', at: 0 };
  await pc.sync.connect();
  const phone = device();
  await phone.sync.connect();
  assert.deepEqual(phone.key, pc.key);
  assert.ok(!fake.main().content.includes('secret-one'));
  assert.equal(fake.byRole('key').length, 1);
});

test('замена и удаление ключа расходятся по устройствам, новее побеждает', async () => {
  const [pc, phone] = await pair();
  assert.equal(fake.byRole('key').length, 0);
  pc.key = { key: 'one', at: 100 };
  await pc.sync.sync();
  await phone.sync.sync();
  assert.equal(phone.key.key, 'one');
  phone.key = { key: 'two', at: 200 };
  await phone.sync.sync();
  await pc.sync.sync();
  assert.equal(pc.key.key, 'two');
  pc.key = { key: '', at: 300 };
  await pc.sync.sync();
  await phone.sync.sync();
  assert.deepEqual([phone.key.key, keyOnDrive()], ['', [{ key: '', at: 300 }]]);
  fake.log.length = 0;
  await phone.sync.sync();
  assert.equal(fake.log.length, 2); // Только проверки, без чтения и записи.
});

test('повреждённый файл ключа и второй файл исправляются', async () => {
  const [pc, phone] = await pair();
  pc.key = { key: 'one', at: 100 };
  await pc.sync.sync();
  const [file] = fake.byRole('key');
  Object.assign(file, { content: 'мусор', headRevisionId: 'x1' });
  await pc.sync.sync();
  assert.deepEqual(keyOnDrive(), [{ key: 'one', at: 100 }]);
  await createDrive('good', 'https://drive.test').createKey(JSON.stringify({ key: 'two', at: 200 }));
  await phone.sync.sync();
  assert.deepEqual([phone.key.key, keyOnDrive()], ['two', [{ key: 'two', at: 200 }]]);
});
