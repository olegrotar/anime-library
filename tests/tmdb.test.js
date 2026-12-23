import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../js/tmdb.js';
import { normalizeItem } from '../js/library.js';

// Ответы придуманы по документации TMDB, ключ не нужен.
const NOW = '2026-12-23';
const KEY = '0123456789abcdef0123456789abcdef';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

async function withFetch(handler, run) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: new URL(url), options });
    return handler(new URL(url), calls.length);
  };
  try { return await run(calls); } finally { globalThis.fetch = real; }
}
const kindOf = (kind) => (e) => e.kind === kind;

const run = (from, count, start, step = 7) => Array.from({ length: count }, (_, i) => ({
  episode_number: from + i,
  air_date: start && new Date(Date.parse(start) + i * step * 864e5).toISOString().slice(0, 10),
}));
const season = (n, count, date, name = `Сезон ${n}`) => ({ season_number: n, episode_count: count, air_date: date, name, poster_path: `/s${n}.jpg` });
const show = (x = {}) => ({
  id: 7, name: 'Клинок', original_name: '刃', original_language: 'ja', first_air_date: '2019-04-06', poster_path: '/p.jpg', status: 'Ended',
  translations: { translations: [{ iso_639_1: 'en', iso_3166_1: 'US', data: { name: 'Blade' } }] },
  seasons: [season(1, 26, '2019-04-06')], ...x,
});
const read = (x, episodes = {}) => T.readShow(show(x), episodes, NOW);

test('ключ API идёт параметром, токен заголовком', async () => {
  await withFetch(() => json({ success: true }), async (calls) => {
    await T.checkKey(T.createClient(KEY));
    await T.checkKey(T.createClient('eyJ.a-b_c.d'));
    assert.equal(calls[0].url.searchParams.get('api_key'), KEY);
    assert.deepEqual(calls[0].options.headers, {});
    assert.equal(calls[1].url.searchParams.has('api_key'), false);
    assert.equal(calls[1].options.headers.Authorization, 'Bearer eyJ.a-b_c.d');
  });
});

test('ошибки различаются: ключ, сеть, сбой, нет записи', async () => {
  const client = T.createClient(KEY, { pause: 0 });
  for (const [status, kind] of [[401, 'key'], [404, 'missing'], [500, 'server'], [429, 'server']]) {
    await withFetch(() => json({}, status), () => assert.rejects(T.checkKey(client), kindOf(kind)));
  }
  await withFetch(() => { throw new TypeError('Failed to fetch'); }, () => assert.rejects(T.checkKey(client), kindOf('offline')));
  await withFetch(() => json({}), async (calls) => {
    await assert.rejects(T.checkKey(T.createClient('ключ с пробелом')), kindOf('key'));
    assert.equal(calls.length, 0);
  });
});

test('после лимита запрос повторяется один раз', async () => {
  await withFetch((_, n) => (n === 1 ? json({}, 429) : json({ ok: 1 })), async (calls) => {
    assert.deepEqual(await T.checkKey(T.createClient(KEY, { pause: 0 })), { ok: 1 });
    assert.equal(calls.length, 2);
  });
});

test('название: русское, иначе английское, иначе оригинал', () => {
  assert.deepEqual(T.pickTitles('Клинок', 'Blade', '刃'), { title: 'Клинок', originalTitle: 'Blade' });
  assert.deepEqual(T.pickTitles('刃', 'Blade', '刃'), { title: 'Blade', originalTitle: '刃' });
  assert.deepEqual(T.pickTitles('刃', '刃', '刃'), { title: '刃', originalTitle: '' });
  assert.deepEqual(T.pickTitles('Naruto', 'Naruto', 'ナルト'), { title: 'Naruto', originalTitle: 'ナルト' });
});

test('поиск отделяет аниме от остального и собирает страницы', async () => {
  const tv = (id, name, x = {}) => ({ id, name, original_name: name, genre_ids: [16], original_language: 'ja', first_air_date: '2007-01-01', poster_path: null, ...x });
  await withFetch((url) => {
    const p = url.searchParams;
    if (url.pathname.endsWith('/movie')) return json({ total_pages: 1, results: [{ id: 1, title: 'Фильм', original_title: '映画', genre_ids: [16], original_language: 'ja', release_date: '', poster_path: '/m.jpg' }] });
    const ru = p.get('language') === 'ru-RU';
    if (p.get('page') === '2') return json({ total_pages: 2, results: [tv(3, 'Мульт', { original_language: 'en' }), tv(1, ru ? 'Клинок' : 'Blade', { original_name: '刃' })] });
    return json({ total_pages: 2, results: [tv(1, ru ? 'Клинок' : 'Blade', { original_name: '刃' }), tv(2, 'Драма', { genre_ids: [18] })] });
  }, async (calls) => {
    const { anime, other } = await T.searchTitles(T.createClient(KEY), 'клинок');
    assert.equal(calls.length, 6);
    assert.deepEqual(anime.map((x) => [x.kind, x.id]), [['tv', 1], ['movie', 1]]);
    assert.deepEqual(other.map((x) => x.id), [2, 3]);
    assert.deepEqual([anime[0].title, anime[0].originalTitle], ['Клинок', 'Blade']);
    assert.deepEqual([anime[0].poster, anime[1].poster, anime[1].year], ['', 'https://image.tmdb.org/t/p/w342/m.jpg', 0]);
  });
});

test('названия сезонов и спецвыпусков', () => {
  const x = read({ seasons: [
    season(0, 18, '2020-01-01', 'Спецматериалы'), season(1, 26, '2019-04-06', 'Unwavering Resolve Arc'),
    season(2, 7, '2021-10-10', 'Бесконечный поезд'), season(3, 11, '2021-12-05', 'Entertainment District Arc'), season(4, 8, '2023-04-09'),
  ] });
  assert.deepEqual(x.seasons.map((s) => s.title), ['Клинок', 'Клинок: Бесконечный поезд', 'Клинок: сезон 3', 'Клинок: сезон 4']);
  assert.deepEqual(x.seasons.map((s) => s.label), ['Сезон 1', 'Сезон 2: Бесконечный поезд', 'Сезон 3', 'Сезон 4']);
  assert.deepEqual([x.special.title, x.special.type, x.special.total, x.special.tmdb.season], ['Клинок: спецвыпуски', 'special', 18, 0]);
  assert.deepEqual([x.whole.total, x.whole.tmdb.season], [52, null]);
  assert.deepEqual(x.seasons[1].tmdb, { kind: 'tv', id: 7, season: 2, from: null });
  assert.equal(x.originalTitle, 'Blade');
});

test('склеенный сезон делится по долгому перерыву', () => {
  const episodes = [...run(1, 28, '2023-09-29'), ...run(29, 10, '2026-01-16')];
  const [s] = read({ seasons: [season(1, 38, '2023-09-29')] }, { 1: episodes }).seasons;
  assert.equal(s.total, 38);
  assert.deepEqual(s.parts.map((p) => [p.title, p.total, p.year, ...p.range, p.tmdb.from]),
    [['Клинок', 28, 2023, 1, 28, 1], ['Клинок: часть 2', 10, 2026, 29, 38, 29]]);
});

test('короткая пауза, одиночная серия и редкие OVA сезон не делят', () => {
  assert.equal(T.splitSeason([...run(1, 12, '2024-01-01'), ...run(13, 12, '2024-04-20')]).length, 0);
  assert.equal(T.splitSeason([...run(1, 24, '2024-01-01'), ...run(25, 1, '2025-01-01')]).length, 0);
  assert.equal(T.splitSeason(run(1, 10, '2006-01-01', 180)).length, 0);
  assert.equal(T.splitSeason(run(1, 20, null)).length, 0);
});

test('у незаконченного показа число серий неизвестно', () => {
  const live = { status: 'Returning Series', seasons: [season(1, 12, '2025-01-01'), season(2, 12, '2026-11-01'), season(3, 0, null)] };
  const totals = (x) => read({ ...live, ...x }).seasons.map((s) => s.total);
  const last = (x) => ({ last_episode_to_air: { season_number: 2, episode_number: 8, air_date: '2026-12-20', ...x } });
  assert.deepEqual(totals({ next_episode_to_air: { season_number: 2, episode_number: 9, air_date: '2026-12-27' } }), [12, 0, 0]);
  assert.deepEqual(totals(last()), [12, 0, 0]);
  assert.deepEqual(totals(last({ episode_type: 'finale' })), [12, 12, 0]);
  assert.deepEqual(totals(last({ air_date: '2026-10-01' })), [12, 12, 0]);
  assert.equal(read(live).seasons[2].upcoming, true);
  assert.equal(read(live).whole.total, 0);
  assert.equal(read({ ...live, seasons: live.seasons.slice(0, 1) }).whole.total, 0);
});

test('сезон без даты не считается будущим, если показ до него дошёл', () => {
  const x = read({ status: 'Returning Series', seasons: [season(1, 61, '1999-10-20'), season(2, 16, null), season(3, 5, null), season(4, 9, null), season(5, 1, null)],
    last_episode_to_air: { season_number: 4, episode_number: 9, air_date: '2026-10-01' } }, { 2: run(62, 16, '2001-03-21') });
  assert.deepEqual(x.seasons.map((s) => [s.total, s.year, s.upcoming]), [[61, 1999, false], [16, 2001, false], [5, 0, false], [9, 0, false], [0, 0, true]]);
});

test('точное название стоит первым', async () => {
  const x = (id, name) => ({ id, name, original_name: name, genre_ids: [16], original_language: 'ja' });
  await withFetch((url) => json({ results: url.pathname.endsWith('/tv') ? [x(1, 'Boruto: Naruto'), x(2, 'Naruto')] : [] }), async () => {
    assert.deepEqual((await T.searchTitles(T.createClient(KEY), 'naruto')).anime.map((r) => r.id), [2, 1]);
  });
});

test('идёт только последняя часть склеенного сезона', () => {
  const x = read({ status: 'Returning Series', seasons: [season(1, 36, '2025-01-01')],
    next_episode_to_air: { season_number: 1, episode_number: 30, air_date: '2026-12-27' } },
  { 1: [...run(1, 24, '2025-01-01'), ...run(25, 12, '2026-11-22')] });
  assert.deepEqual(x.seasons[0].parts.map((p) => p.total), [24, 0]);
});

test('длинные сезоны запрашиваются одним дополнительным запросом', async () => {
  await withFetch((url) => json(url.searchParams.get('append_to_response') === 'translations'
    ? show({ seasons: [season(1, 38, '2023-09-29'), season(2, 11, '2026-01-01')] })
    : { 'season/1': { episodes: [...run(1, 28, '2023-09-29'), ...run(29, 10, '2026-01-16')] } }), async (calls) => {
    const x = await T.loadShow(T.createClient(KEY), 7, undefined, new Date(2026, 11, 23));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url.searchParams.get('append_to_response'), 'season/1');
    assert.deepEqual(x.seasons.map((s) => s.parts.length), [2, 0]);
  });
});

const entry = (tmdb, x = {}) => normalizeItem({ id: 'a', title: 'Клинок', total: 12, tmdb: { kind: 'tv', id: 7, ...tmdb }, ...x });
const ref = (seasonNumber, from = null, id = 7) => ({ kind: 'tv', id, season: seasonNumber, from });

test('одно и то же не добавляется дважды', () => {
  const inside = (tmdb, r) => Boolean(T.findAdded([entry(tmdb)], r).inside);
  const parts = (tmdb, r) => T.findAdded([entry(tmdb)], r).parts.length;
  assert.equal(inside({ season: 1 }, ref(1)), true);
  assert.equal(inside({ season: 1 }, ref(2)), false);
  assert.equal(inside({ season: 1 }, ref(1, null, 8)), false);
  assert.equal(inside({ season: 1 }, ref(1, 29)), true);
  assert.equal(inside({ season: null }, ref(3)), true);
  assert.equal(inside({ season: null }, ref(0)), false);
  assert.equal(inside({ season: 1, from: 1 }, ref(1, 29)), false);
  assert.equal(parts({ season: 1, from: 1 }, ref(1)), 1);
  assert.equal(parts({ season: 2 }, ref(null)), 1);
  assert.equal(parts({ season: 0 }, ref(null)), 0);
  assert.equal(T.findAdded([entry({ kind: 'movie', season: null })], { kind: 'movie', id: 7, season: null, from: null }).inside.id, 'a');
});

test('номер, сезон и часть TMDB сохраняются без искажений', () => {
  const tmdb = { kind: 'tv', id: 1360838, season: 1, from: 29 };
  assert.deepEqual(normalizeItem({ title: 'А', tmdb }).tmdb, tmdb);
  assert.deepEqual(normalizeItem({ title: 'А', tmdb: { kind: 'tv', id: 5, season: 0 } }).tmdb, { kind: 'tv', id: 5, season: 0, from: null });
});

test('обновление меняет данные базы и не трогает записанное пользователем', () => {
  const old = entry({ season: 1 }, { total: 0, watched: 5, score: 9, note: 'н', status: 'watching', updatedAt: 1 });
  const x = T.refreshItem(old, { title: 'Новое', originalTitle: 'New', year: 2020, poster: '', total: 12 }, 99);
  assert.deepEqual([x.title, x.total, x.watched, x.score, x.note, x.updatedAt, x.checkedAt], ['Новое', 12, 5, 9, 'н', 1, 99]);
  const seen = entry({ season: 1 }, { total: 24, watched: 24, status: 'completed' });
  assert.equal(T.refreshItem(seen, { title: 'К', originalTitle: '', total: 47 }, 99).total, 24);
  assert.equal(T.refreshItem(old, { title: 'К', originalTitle: '', total: 3 }, 99).total, 0);
});

test('проверяется то, что выходит, раз в день, остальное раз в 150 дней', () => {
  const day = 864e5;
  const now = 1000 * day;
  const due = (days, x) => T.needsRefresh({ ...entry({ season: 1 }, x), checkedAt: now - days * day }, now);
  assert.deepEqual([due(0.5, { total: 0 }), due(2, { total: 0 }), due(2), due(151)], [false, true, false, true]);
  assert.equal(due(2, { total: 0, type: 'movie' }), false);
  assert.equal(T.needsRefresh(normalizeItem({ title: 'Без базы' }), now), false);
});

test('обновление: один запрос на сериал, без сети ничего не меняется', async () => {
  const items = [entry({ season: 1 }, { total: 0 }), entry({ season: 2 }, { id: 'b', total: 0 })];
  const now = Date.parse('2026-12-23T12:00:00Z');
  await withFetch(() => json(show({ seasons: [season(1, 12, '2019-04-06'), season(2, 11, '2020-04-06')] })), async (calls) => {
    const done = await T.refreshItems(T.createClient(KEY), items, now);
    assert.equal(calls.length, 1);
    assert.deepEqual(done.map((x) => [x.id, x.title, x.total]), [['a', 'Клинок', 12], ['b', 'Клинок: сезон 2', 11]]);
  });
  await withFetch(() => { throw new TypeError(); }, async () => assert.deepEqual(await T.refreshItems(T.createClient(KEY), items, now), []));
  await withFetch(() => json({}, 404), async () => assert.deepEqual(
    (await T.refreshItems(T.createClient(KEY), items, now)).map((x) => [x.title, x.checkedAt]), [['Клинок', now], ['Клинок', now]]));
});
