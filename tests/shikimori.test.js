import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/shikimori.js';
import { emptyLibrary, normalizeItem, normalizeLibrary, removeLeft, restoreLeft } from '../js/library.js';
import { mergeLibraries, restoreCopy } from '../js/merge.js';
import { TmdbError, readShow } from '../js/tmdb.js';

// Все названия и ответы придуманы.
const NOW = Date.parse('2026-12-23');
const day = (start, i, step = 7) => new Date(Date.parse(start) + i * step * 864e5).toISOString().slice(0, 10);
const run = (from, count, start) => Array.from({ length: count }, (_, i) => ({ episode_number: from + i, air_date: day(start, i) }));
const season = (n, episode_count, air_date) => ({ season_number: n, episode_count, air_date, name: `Сезон ${n}`, poster_path: null });
const show = (seasons, x = {}) => ({ id: 7, name: 'Маяк', original_name: '灯', original_language: 'ja', first_air_date: '2019-01-01', status: 'Ended', seasons, ...x });
const read = (seasons, episodes = {}, x) => readShow(show(seasons, x), episodes, '2026-12-23');
const entry = (x = {}) => ({
  shikimoriId: 1, malId: 1, title: 'Маяк', originalTitle: 'Beacon', names: ['Маяк', 'Beacon'], type: 'tv', start: '2020-01-05', year: 2020, total: 12,
  status: 'completed', watched: 12, score: 8, rewatches: 1, note: 'н', createdAt: 5, updatedAt: 9, ...x,
});
const choiceOf = (season = 1, from = null, id = 7) => ({ choice: { type: 'tv', title: `Маяк ${season}`, total: 12, tmdb: { kind: 'tv', id, season, from } } });

test('точное совпадение: сезон, часть, весь сериал', () => {
  const plain = read([season(1, 12, '2020-01-05'), season(2, 13, '2021-01-05')]);
  assert.equal(S.matchShow(entry(), plain).choice.tmdb.season, 1);
  assert.equal(S.matchShow(entry({ start: '2021-01-09', total: 13 }), plain).choice.tmdb.season, 2);
  assert.equal(S.matchShow(entry({ total: 25 }), plain).choice.tmdb.season, null);
  const merged = read([season(1, 24, '2020-01-05')], { 1: [...run(1, 12, '2020-01-05'), ...run(13, 12, '2021-01-05')] });
  assert.deepEqual([1, 13].map((from, i) => S.matchShow(entry({ start: i ? '2021-01-05' : '2020-01-05' }), merged).choice.tmdb.from === from), [true, true]);
});

test('без точного совпадения запись не добавляется, причина понятна', () => {
  const x = read([season(1, 24, '2020-01-05'), season(2, 24, '2021-01-05'), season(3, 10, '2022-01-05')]);
  assert.deepEqual(S.matchShow(entry({ total: 120 }), x), { reason: 'count', found: 24 });
  assert.deepEqual(S.matchShow(entry({ total: 48 }), x), { reason: 'seasons', found: 0 });
  assert.deepEqual(S.matchShow(entry({ start: '2015-01-05' }), x), { reason: 'date', found: 0 });
  assert.deepEqual(S.matchShow(entry({ start: null }), x), { reason: 'date', found: 0 });
});

test('число серий неизвестно: идущий сериал берётся целиком', () => {
  const x = read([season(1, 61, '2020-01-05'), season(2, 16, '2021-01-05')], {}, { status: 'Returning Series' });
  assert.equal(S.matchShow(entry({ total: 0 }), x).choice.tmdb.season, null);
});

const clientOf = (answers) => {
  const calls = [];
  return { calls, get: async (path, params) => {
    calls.push(path + (params.query ? `?${params.query}` : ''));
    const x = answers[path];
    if (x instanceof Error) throw x;
    if (x) return x;
    if (path.startsWith('/search')) return { results: [], total_pages: 1 };
    throw new TmdbError('missing');
  } };
};
const animeTv = { id: 7, name: 'Маяк', original_name: '灯', first_air_date: '2020-01-05', genre_ids: [16], original_language: 'ja' };

test('сверка: таблица, затем название; спецвыпуски и фильмы', async () => {
  const client = clientOf({
    '/tv/7': show([season(1, 12, '2020-01-05'), season(2, 12, '2021-01-05')]),
    '/search/tv': { results: [animeTv], total_pages: 1 },
    '/search/movie': { results: [{ ...animeTv, id: 9, name: undefined, title: 'Маяк', original_title: '灯', release_date: '2020-05-01' }], total_pages: 1 },
  });
  const match = S.createMatcher(client, new Map([[1, { tv: 7, movies: [], special: false }], [2, { tv: 7, movies: [], special: true }], [4, { tv: 404, movies: [], special: false }]]));
  assert.equal((await match(entry())).choice.tmdb.season, 1);
  assert.equal((await match(entry({ start: '2021-01-05' }))).choice.tmdb.season, 2);
  assert.equal(client.calls.filter((x) => x === '/tv/7').length, 1);
  assert.equal((await match(entry({ malId: 2, type: 'ova' }))).reason, 'special');
  assert.equal((await match(entry({ malId: 3 }))).choice.tmdb.season, 1);
  assert.equal((await match(entry({ malId: 4 }))).choice.tmdb.season, 1);
  assert.equal((await match(entry({ malId: 3, names: ['Другое'] }))).reason, 'missing');
  assert.deepEqual((await match(entry({ malId: 2, type: 'movie', total: 1 }))).choice.tmdb, { kind: 'movie', id: 9, season: null, from: null });
  assert.equal((await match(entry({ malId: 3, type: 'movie', total: 1, year: 2001 }))).reason, 'date');
});

test('после обрыва сверка продолжается с непроверенных', async () => {
  const list = Array.from({ length: 20 }, (_, i) => entry({ shikimoriId: i + 1 }));
  const results = new Map();
  let broken = true;
  const seen = [];
  const match = async (x) => {
    if (broken && x.shikimoriId > 10) throw new TmdbError('offline');
    seen.push(x.shikimoriId);
    return choiceOf(x.shikimoriId);
  };
  await assert.rejects(S.matchAll(list, match, results), (e) => e.kind === 'offline');
  assert.equal(results.size, 10);
  broken = false;
  await S.matchAll(list, match, results);
  assert.deepEqual([results.size, new Set(seen).size, seen.length], [20, 20, 20]);
});

const list = [entry(), entry({ shikimoriId: 2, status: 'watching', watched: 3 }), entry({ shikimoriId: 3, total: 120, watched: 120 })];
const results = new Map([[1, choiceOf(1)], [2, choiceOf(2)], [3, { reason: 'count', found: 24 }]]);
const imported = (lib = emptyLibrary()) => normalizeLibrary(JSON.parse(JSON.stringify(S.applyImport(lib, S.planImport(lib, list, results, NOW), new Set(), NOW))));

test('данные пользователя переносятся как есть, остальное уходит в отдельный список', () => {
  const lib = imported();
  const [a] = lib.items;
  assert.deepEqual([a.id, a.status, a.watched, a.score, a.rewatches, a.note, a.updatedAt, a.startedAt, a.finishedAt], ['shikimori-1', 'completed', 12, 8, 1, 'н', 9, '', '']);
  assert.deepEqual([lib.items.length, lib.left.length], [2, 1]);
  const [x] = lib.left;
  assert.deepEqual([x.title, x.status, x.watched, x.total, x.score, x.note, x.reason, x.found], ['Маяк', 'completed', 120, 120, 8, 'н', 'count', 24]);
});

test('повторный импорт не создаёт дублей и не меняет записи', () => {
  const lib = imported();
  lib.items[1] = { ...lib.items[1], watched: 7, updatedAt: NOW + 1 };
  assert.deepEqual(S.toMatch(lib, list), []);
  const plan = S.planImport(lib, list, new Map(), NOW + 2);
  assert.deepEqual([plan.added.length, plan.have.length, plan.left.length, plan.leftBefore.length], [0, 2, 0, 1]);
  assert.deepEqual(plan.have.map(S.differs), [false, true]);
  assert.deepEqual(S.applyImport(lib, plan).items, lib.items);
});

test('запись, добавленная через поиск, остаётся', () => {
  const own = normalizeItem({ id: 'own', title: 'Моё', status: 'dropped', tmdb: { kind: 'tv', id: 7, season: 1 } });
  const lib = imported({ ...emptyLibrary(), items: [own] });
  assert.deepEqual(lib.items.map((x) => x.id), ['own', 'shikimori-2']);
  assert.deepEqual(lib.items[0], own);
});

test('две записи Shikimori на один сезон TMDB: вторая идёт в отдельный список', () => {
  const plan = S.planImport(emptyLibrary(), list.slice(0, 2), new Map([[1, choiceOf(1)], [2, choiceOf(1)]]), NOW);
  assert.deepEqual([plan.added.length, plan.left[0].reason], [1, 'double']);
});

test('удалённое в приложении возвращается, только если отметить', () => {
  const lib = imported();
  const without = { ...lib, items: lib.items.slice(1), deleted: { 'shikimori-1': NOW + 5 } };
  assert.deepEqual(S.toMatch(without, list).map((x) => x.shikimoriId), [1]);
  const plan = S.planImport(without, list, results, NOW + 9);
  assert.deepEqual([plan.added.length, plan.deleted.length], [0, 1]);
  assert.equal(S.applyImport(without, plan).items.length, 1);
  const back = S.applyImport(without, plan, new Set(['shikimori-1']), NOW + 9);
  assert.deepEqual([back.items.length, back.deleted], [2, {}]);
  const undone = S.undoImport(back);
  assert.deepEqual([undone.items.length, undone.deleted['shikimori-1'], undone.undone], [1, NOW + 9, {}]);
  assert.equal(S.planImport(undone, list, results, NOW + 20).deleted.length, 1); // Удалил всё-таки пользователь.
});

test('отмена возвращает прежний список и не трогает изменённое позже', () => {
  const own = normalizeItem({ id: 'own', title: 'Моё' });
  const before = { ...emptyLibrary(), items: [own] };
  const lib = imported(before);
  const { deleted, undone, ...rest } = S.undoImport(lib);
  assert.deepEqual({ ...rest, deleted: {}, undone: {} }, before);
  const again = S.planImport({ ...rest, deleted, undone }, list, results, NOW + 20);
  assert.deepEqual([again.added.length, again.deleted.length, again.left.length], [2, 0, 1]); // Отменённый импорт можно повторить.
  lib.items[1] = { ...lib.items[1], updatedAt: NOW + 1 };
  const plan = S.undoPlan(lib);
  assert.deepEqual([plan.removed.length, plan.kept, plan.left], [1, 1, 1]);
  assert.deepEqual(S.undoImport(lib).items.map((x) => x.id), ['own', 'shikimori-1']);
});

test('копия хранит отдельный список, слияние не теряет его', () => {
  const lib = imported();
  const merged = mergeLibraries(emptyLibrary(), lib);
  assert.deepEqual([merged.left, merged.lastImport], [lib.left, lib.lastImport]);
  const old = normalizeLibrary({ version: 1, items: [] });
  assert.deepEqual(old, emptyLibrary());
  assert.equal(mergeLibraries(lib, old).left.length, 1);
});

test('убранное из отдельного списка не возвращается само', () => {
  const lib = imported();
  const gone = removeLeft(lib, [3], NOW + 5);
  assert.deepEqual([gone.left, gone.items], [[], lib.items]);
  // Ни с устройства со старым списком, ни при повторном импорте.
  for (const both of [mergeLibraries(gone, lib), mergeLibraries(lib, gone)]) assert.deepEqual(both.left, []);
  assert.deepEqual(S.toMatch(gone, list), []);
  const plan = S.planImport(gone, list, new Map(), NOW + 9);
  assert.deepEqual([plan.left.length, plan.leftBefore.length, plan.dismissed.length], [0, 0, 1]);
  assert.deepEqual(S.applyImport(gone, plan, new Set(), NOW + 9).left, []);
  // Отмена импорта решение пользователя не стирает.
  assert.equal(S.planImport(S.undoImport(gone), list, results, NOW + 20).dismissed.length, 1);
});

test('отмена удаления возвращает запись на место и на других устройствах', () => {
  const [x] = imported().left;
  const lib = { ...imported(), left: [x, { ...x, shikimoriId: 4 }, { ...x, shikimoriId: 5 }] };
  const gone = removeLeft(lib, [4], NOW + 5);
  const back = restoreLeft(gone, lib.left, [4], NOW + 6);
  assert.deepEqual(back.left.map((o) => o.shikimoriId), [3, 4, 5]);
  assert.deepEqual(back.deleted, {});
  assert.equal(mergeLibraries(gone, back).left.length, 3);
  assert.equal(restoreLeft(back, lib.left, [4]).left.length, 3); // Второй раз не дублирует.
  assert.equal(removeLeft(lib, [3, 4, 5], NOW + 5).left.length, 0);
});

test('загрузка старой копии не считается удалением из отдельного списка', () => {
  const lib = restoreCopy(imported(), emptyLibrary(), NOW + 5);
  assert.equal(lib.left.length, 0);
  assert.equal(S.planImport(lib, list, results, NOW + 9).left.length, 1);
});

test('чтение списка: порции по 50, ошибки', async () => {
  const real = globalThis.fetch;
  const rates = Array.from({ length: 60 }, (_, i) => ({ target_id: i + 1, status: 'planned', episodes: 0, score: 0, rewatches: 0, text: null, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-02T00:00:00Z' }));
  let posts = 0;
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
  try {
    globalThis.fetch = async (url, options) => {
      if (url.includes('/users/')) return reply({ id: 5 });
      if (url.includes('/user_rates')) return reply(rates);
      posts += 1;
      const ids = JSON.parse(options.body).query.match(/ids:"([^"]+)"/)[1].split(',');
      return reply({ data: { animes: ids.filter((id) => id !== '60').map((id) => ({ id, malId: id, russian: `Аниме ${id}`, name: 'x', kind: 'tv_special', episodes: 1, airedOn: { date: '2020-01-01', year: 2020 } })) } });
    };
    const got = await S.loadList('кто-то', undefined, 0);
    assert.deepEqual([got.length, posts, got[0].type, got[0].start, got[59].title], [60, 2, 'special', '2020-01-01', 'Shikimori № 60']);
    for (const [status, kind] of [[404, 'nick'], [403, 'closed'], [500, 'server']]) {
      globalThis.fetch = async () => reply({}, status);
      await assert.rejects(S.loadList('x', undefined, 0), (e) => e.kind === kind);
    }
    globalThis.fetch = async () => { throw new TypeError(); };
    await assert.rejects(S.loadList('x', undefined, 0), (e) => e.kind === 'offline');
  } finally { globalThis.fetch = real; }
});
