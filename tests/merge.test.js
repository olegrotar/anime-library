import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyLibrary, normalizeItem, normalizeLibrary, putItem, removeItem } from '../js/library.js';
import { applyEdit, compareCopy, editedIds, mergeLibraries as merge, restoreCopy, sameLibrary } from '../js/merge.js';
import { applyImport, planImport, undoImport } from '../js/shikimori.js';

const item = (x = {}) => normalizeItem({ id: 'a', title: 'А', type: 'tv', total: 12, createdAt: 1, updatedAt: 10, checkedAt: 5, ...x });
const lib = (items = [], rest = {}) => normalizeLibrary({ version: 1, items, ...rest });
const get = (l, id = 'a') => l.items.find((x) => x.id === id);
const edit = (l, change, now, id = 'a') => putItem(l, applyEdit(l, get(l, id), { ...get(l, id), ...change }, now));
// Объединение в любом порядке даёт одно и то же.
const both = (a, b) => {
  const one = merge(a, b);
  assert.ok(sameLibrary(one, merge(b, a)), 'порядок не важен');
  assert.ok(sameLibrary(one, merge(one, a)) && sameLibrary(one, merge(b, one)), 'повтор ничего не меняет');
  return one;
};

test('правка против правки: части записи не стирают друг друга, внутри части побеждает новая', () => {
  const start = lib([item()]);
  const pc = edit(start, { score: 8 }, 100);
  const phone = edit(start, { status: 'watching', watched: 5 }, 200);
  assert.deepEqual((({ score, watched, status }) => [score, watched, status])(get(both(pc, phone))), [8, 5, 'watching']);
  assert.equal(get(both(edit(start, { score: 3 }, 300), pc)).score, 3);
  assert.equal(get(both(edit(start, { note: 'раз' }, 5), edit(start, { note: 'два' }, 5))).note.length, 3);
});

test('правка против удаления: побеждает более позднее', () => {
  const start = lib([item()]);
  const removed = removeItem(start, 'a', 150);
  assert.equal(both(edit(start, { score: 8 }, 100), removed).items.length, 0);
  const alive = both(edit(start, { score: 8 }, 200), removed);
  assert.deepEqual([alive.items.length, alive.deleted], [1, {}]);
});

test('часы отстают: правка после чужой правки или удаления всё равно новее', () => {
  const seen = lib([item({ updatedAt: 9000 })]);
  assert.equal(get(both(edit(seen, { score: 7 }, 50), seen)).score, 7);
  assert.equal(both(removeItem(seen, 'a', 50), seen).items.length, 0);
  const gone = removeItem(seen, 'a', 9500);
  const back = putItem(gone, applyEdit(gone, null, get(seen), 60));
  assert.equal(both(back, gone).items.length, 1);
});

test('обновление из TMDB не побеждает правку и не теряется само', () => {
  const start = lib([item({ total: 0, watched: 3, status: 'watching' })]);
  const edited = edit(start, { watched: 9, score: 8 }, 100);
  const fresh = lib([{ ...get(start), title: 'Новое', total: 24, checkedAt: 99999 }]);
  const x = get(both(edited, fresh));
  assert.deepEqual([x.watched, x.score, x.title, x.total, x.updatedAt], [9, 8, 'Новое', 24, 100]);
  assert.equal(removeItem(start, 'a', 100).items.length, both(removeItem(start, 'a', 100), fresh).items.length);
  assert.deepEqual(editedIds(start, fresh), []);
  assert.deepEqual(editedIds(start, edited), ['a']);
  assert.deepEqual(editedIds(start, removeItem(start, 'a', 5)), ['a']);
});

test('число серий: у просмотренного не растёт, просмотренное не обрезается', () => {
  const start = lib([item({ status: 'watching', watched: 11 })]);
  const done = edit(start, { status: 'completed', watched: 12 }, 100);
  const grown = lib([{ ...get(start), total: 13, checkedAt: 500 }]);
  assert.deepEqual([get(both(done, grown)).total, get(both(done, grown)).watched], [12, 12]);
  const more = lib([item({ total: 30, watched: 20, status: 'watching', updatedAt: 100 })]);
  assert.equal(get(both(more, lib([item({ checkedAt: 500 })]))).watched, 20);
  const odd = lib([item({ status: 'completed', watched: 10 })]);
  assert.deepEqual(both(odd, odd).items, odd.items); // Необычные, но настоящие данные не «исправляются».
});

test('форма, открытая до чужой правки, не затирает её', () => {
  const start = lib([item()]);
  const opened = get(start);
  const synced = edit(start, { status: 'watching', watched: 4 }, 100);
  const saved = applyEdit(synced, opened, { ...opened, score: 9 }, 200);
  assert.deepEqual([saved.score, saved.watched, saved.status], [9, 4, 'watching']);
});

test('одно аниме добавили на двух устройствах: остаётся одна запись, заполненная не теряется', () => {
  const tmdb = { kind: 'tv', id: 7, season: 1 };
  const a = lib([item({ id: 'x', tmdb, status: 'completed', watched: 12, score: 9, updatedAt: 10 })]);
  const b = lib([item({ id: 'b', tmdb, note: 'с телефона', updatedAt: 500 })]);
  const one = both(a, b);
  assert.equal(one.items.length, 1);
  assert.deepEqual([one.items[0].status, one.items[0].score, one.items[0].note], ['completed', 9, 'с телефона']);
  const other = lib([item({ id: 'c', tmdb: { ...tmdb, from: 13 } }), item({ id: 'd', tmdb })]);
  assert.equal(both(other, other).items.length, 2); // Другая часть сезона — другая запись.
  const twins = lib([item({ id: 'shikimori-1', shikimoriId: 1, tmdb }), item({ id: 'shikimori-2', shikimoriId: 2, tmdb })]);
  assert.equal(both(twins, twins).items.length, 2);
});

// ---------- Импорт ----------

const entry = (n) => ({ shikimoriId: n, malId: n, title: `A${n}`, originalTitle: '', names: [], type: 'tv', year: 2020, start: '', total: 12, status: 'completed', watched: 12, score: 7, rewatches: 0, note: '', createdAt: 5, updatedAt: 6 });
const entries = [1, 2, 3].map(entry);
const found = new Map([1, 2].map((n) => [n, { choice: { title: `T${n}`, type: 'tv', total: 12, tmdb: { kind: 'tv', id: n, season: 1, from: null } } }]).concat([[3, { reason: 'count', found: 5 }]]));
const doImport = (l, now, restore) => normalizeLibrary(applyImport(l, planImport(l, entries, found, now), new Set(restore), now));
const ids = (l) => l.items.map((x) => x.id).sort();

test('отмена импорта убирает записи и на другом устройстве, кроме изменённых там', () => {
  const pc = doImport(lib([item()]), 1000);
  const phone = merge(emptyLibrary(), pc);
  assert.deepEqual([phone.items.length, phone.left.length], [3, 1]);
  const undone = undoImport(pc);
  const all = both(undone, phone);
  assert.deepEqual([ids(all), all.left, all.lastImport], [['a'], [], null]);
  const slow = edit(phone, { score: 10 }, 20, 'shikimori-2'); // Часы телефона отстают.
  assert.deepEqual(ids(both(undone, slow)), ['a', 'shikimori-2']);
});

test('повторный импорт после отмены возвращает записи на все устройства', () => {
  const first = doImport(lib(), 1000);
  const undone = undoImport(first);
  const again = doImport(undone, 900); // Даже если часы перевели назад.
  assert.equal(again.items.length, 2);
  const all = both(merge(undone, first), again);
  assert.deepEqual([all.items.length, all.left.length, all.lastImport.ids.length], [2, 1, 2]);
});

test('восстановленная импортом запись побеждает старое удаление', () => {
  const base = doImport(lib(), 1000);
  const removed = removeItem(base, 'shikimori-1', 2000);
  const back = doImport(removed, 3000, ['shikimori-1']);
  assert.deepEqual(ids(both(back, removed)), ['shikimori-1', 'shikimori-2']);
  const undone = undoImport(back);
  assert.deepEqual(ids(both(undone, back)), ['shikimori-2']);
  assert.equal(planImport(both(undone, back), entries, found).deleted.length, 1);
});

test('старый список без новых полей объединяется, отметки не нужны', () => {
  const old = { version: 1, items: [{ ...item(), edits: undefined, addedAt: undefined }], deleted: {}, left: [], lastImport: { at: 50, ids: ['a'], left: [], restored: {} } };
  const all = both(normalizeLibrary(old), emptyLibrary());
  assert.equal(all.items.length, 1);
  assert.equal(both(undoImport(all), all).items.length, 0);
});

// ---------- Копии ----------

test('восстановление копии побеждает на всех устройствах и не меняет порядок «недавних»', () => {
  const copy = doImport(lib([item(), item({ id: 'b', score: 5 })]), 1000);
  let now = removeItem(edit(copy, { score: 1 }, 2000, 'b'), 'a', 2100);
  now = putItem(now, item({ id: 'new', updatedAt: 2200 }));
  assert.deepEqual(compareCopy(now, copy), { back: 1, changed: 1, gone: 1, total: 4 });
  const restored = restoreCopy(now, copy, 50);
  const all = both(restored, now);
  assert.deepEqual([ids(all), get(all, 'b').score, get(restored, 'a').updatedAt, all.left.length], [ids(copy), 5, 10, 1]);
  const after = edit(all, { score: 2 }, 60, 'b');
  assert.equal(get(both(after, restored), 'b').score, 2);
});

// ---------- Случайные действия ----------

test('три устройства со случайными действиями и часами приходят к одному списку', () => {
  let seed = 1;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let round = 0; round < 60; round += 1) {
    const skew = [0, -5000, 7000];
    let drive = doImport(lib([item(), item({ id: 'b' }), item({ id: 'c', tmdb: { kind: 'tv', id: 1, season: 1 } })]), 1000);
    const dev = [drive, drive, drive];
    for (let step = 0; step < 40; step += 1) {
      const d = rnd(3);
      const now = 10000 + step * 100 + skew[d];
      const some = dev[d].items[rnd(dev[d].items.length || 1)];
      const act = rnd(9);
      if (act < 3 && some) dev[d] = edit(dev[d], [{ score: rnd(10) + 1 }, { watched: rnd(12), status: 'watching' }, { note: `n${step}` }][act], now, some.id);
      else if (act === 3 && some) dev[d] = removeItem(dev[d], some.id, now);
      else if (act === 4) dev[d] = putItem(dev[d], item({ id: `n${round}-${step}`, updatedAt: now, tmdb: { kind: 'tv', id: rnd(4) + 1, season: 1 } }));
      else if (act === 5) dev[d] = undoImport(dev[d]);
      else if (act === 6) dev[d] = doImport(dev[d], now);
      else { drive = merge(dev[d], drive); dev[d] = drive; }
    }
    for (let pass = 0; pass < 2; pass += 1) for (let d = 0; d < 3; d += 1) { drive = merge(dev[d], drive); dev[d] = drive; }
    for (const l of dev) {
      assert.ok(sameLibrary(l, drive), `раунд ${round}`);
      assert.ok(sameLibrary(normalizeLibrary(JSON.parse(JSON.stringify(l))), l), 'хранение не меняет список');
    }
    assert.ok(sameLibrary(merge(drive, drive), drive));
  }
});
