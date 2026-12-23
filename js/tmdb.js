// Запросы к TMDB и разбор ответов. Без DOM и хранилища: пригодится и для импорта.
import { today } from './library.js';

const API = 'https://api.themoviedb.org/3';
const DAY = 86_400_000;

// kind: 'key' (ключ не принят), 'offline', 'missing' (нет такой записи), 'server' (сбой или лимит).
export class TmdbError extends Error {
  constructor(kind, message = kind) {
    super(message);
    this.kind = kind;
  }
}

const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

// Подходит и ключ API из 32 знаков, и длинный токен доступа для чтения.
export function createClient(key, { pause = 1500 } = {}) {
  const isShort = /^[0-9a-f]{32}$/i.test(key);

  async function get(path, params = {}, signal, retry = true) {
    if (!/^[\w.-]+$/.test(key)) throw new TmdbError('key');
    const url = new URL(API + path);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    if (isShort) url.searchParams.set('api_key', key);
    let response;
    try {
      response = await fetch(url, { signal, headers: isShort ? {} : { Authorization: `Bearer ${key}` } });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new TmdbError('offline');
    }
    if (response.status === 429 && retry) {
      await wait(pause);
      signal?.throwIfAborted();
      return get(path, params, signal, false);
    }
    if (response.status === 401) throw new TmdbError('key');
    if (response.status === 404) throw new TmdbError('missing');
    if (!response.ok) throw new TmdbError('server', `TMDB ответил ошибкой ${response.status}`);
    try {
      return await response.json();
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new TmdbError('offline');
    }
  }
  return { get };
}

export const checkKey = (client) => client.get('/authentication');

// ---------- Названия и постеры ----------

const RU = 'ru-RU';
const EN = 'en-US';
const cyrillic = (s) => /[а-яё]/i.test(s);
const text = (s) => (typeof s === 'string' ? s.trim() : '');
const yearOf = (date) => Number(text(date).slice(0, 4)) || 0;

export const posterUrl = (path) => (/^\/[\w.-]+$/.test(path ?? '') ? `https://image.tmdb.org/t/p/w342${path}` : '');

// Без перевода TMDB подставляет в русское поле оригинал, поэтому сверяем его с оригиналом.
export function pickTitles(ru, en, original) {
  [ru, en, original] = [ru, en, original].map(text);
  const title = ru && (cyrillic(ru) || ru !== original) ? ru : en || original || ru;
  return { title, originalTitle: [en, original].find((x) => x && x !== title) ?? '' };
}

// ---------- Поиск ----------

const PAGES = 3;
const LANGUAGES = new Set(['ja', 'zh', 'cn', 'ko']);
export const isAnime = (x) => (x.genre_ids ?? x.genres?.map((g) => g.id) ?? []).includes(16) && LANGUAGES.has(x.original_language);

const nameOf = (x) => x.name ?? x.title;
const originalOf = (x) => x.original_name ?? x.original_title;

async function searchKind(client, kind, query, signal) {
  const page = (language, n) => client.get(`/search/${kind}`, { query, language, page: n, include_adult: false }, signal);
  const [ru, en] = await Promise.all([page(RU, 1), page(EN, 1)]);
  const rest = Array.from({ length: Math.min(PAGES, ru.total_pages ?? 1) - 1 }, (_, i) => i + 2);
  const more = await Promise.all(rest.flatMap((n) => [page(RU, n), page(EN, n)]));
  const join = (first, shift) => [first, ...more.filter((_, i) => i % 2 === shift)].flatMap((x) => x.results ?? []);
  const english = new Map(join(en, 1).map((x) => [x.id, nameOf(x)]));
  const seen = new Set(); // Одна запись может попасть на две страницы.
  return join(ru, 0).filter((x) => !seen.has(x.id) && seen.add(x.id)).map((x) => ({
    kind,
    id: x.id,
    ...pickTitles(nameOf(x), english.get(x.id), originalOf(x)),
    year: yearOf(x.first_air_date ?? x.release_date),
    poster: posterUrl(x.poster_path),
    anime: isAnime(x),
  }));
}

const fold = (s) => s.toLowerCase().replaceAll('ё', 'е');

// Сериалы и фильмы чередуются: у TMDB для них отдельная выдача, каждая по убыванию совпадения.
// Точное название поднимаем наверх: по запросу «naruto» TMDB ставит выше спин-оффы.
export async function searchTitles(client, query, signal) {
  const lists = await Promise.all(['tv', 'movie'].map((kind) => searchKind(client, kind, query, signal)));
  const mixed = Array.from({ length: Math.max(...lists.map((l) => l.length)) }, (_, i) => lists.map((l) => l[i])).flat().filter(Boolean);
  const exact = (x) => [x.title, x.originalTitle].some((s) => fold(s) === fold(query));
  mixed.sort((a, b) => exact(b) - exact(a));
  return { anime: mixed.filter((x) => x.anime), other: mixed.filter((x) => !x.anime) };
}

// ---------- Фильм ----------

const englishName = (x) => {
  const all = (x.translations?.translations ?? []).filter((t) => t.iso_639_1 === 'en');
  const data = (all.find((t) => t.iso_3166_1 === 'US') ?? all[0])?.data;
  const original = x.original_language === 'en' ? originalOf(x) : '';
  return text(data?.name ?? data?.title) || original;
};

export const movieChoice = (x) => ({
  type: 'movie', title: x.title, originalTitle: x.originalTitle, year: x.year, poster: x.poster, total: 1, airing: false,
  tmdb: { kind: 'movie', id: x.id, season: null, from: null },
});

export async function loadMovie(client, id, signal) {
  const x = await client.get(`/movie/${id}`, { language: RU, append_to_response: 'translations' }, signal);
  return movieChoice({ id, ...pickTitles(x.title, englishName(x), x.original_title), year: yearOf(x.release_date), poster: posterUrl(x.poster_path) });
}

// ---------- Сериал ----------

const APPEND_LIMIT = 20;
const LONG_SEASON = 14; // Короче склеенных сезонов не бывает, их серии нужны, только если у сезона нет даты.

export async function loadShow(client, id, signal, now = new Date()) {
  const show = await client.get(`/tv/${id}`, { language: RU, append_to_response: 'translations' }, signal);
  const long = (show.seasons ?? []).filter((s) => s.season_number > 0 && (s.episode_count >= LONG_SEASON || (s.episode_count && !s.air_date))).map((s) => s.season_number);
  const chunks = [];
  while (long.length) chunks.push(long.splice(0, APPEND_LIMIT));
  const answers = await Promise.all(chunks.map((c) => client.get(`/tv/${id}`, {
    language: RU, append_to_response: c.map((n) => `season/${n}`).join(','),
  }, signal)));
  const episodes = {};
  for (const answer of answers) {
    for (const [key, value] of Object.entries(answer)) {
      if (key.startsWith('season/')) episodes[key.slice(7)] = value?.episodes ?? [];
    }
  }
  return readShow(show, episodes, today(now));
}

const BREAK = 61 * DAY;
const MIN_PART = 3; // Одиночная серия после перерыва — не новая часть, как и OVA раз в полгода.

// Делит сезон по перерывам в показе: TMDB иногда хранит несколько сезонов как один.
export function splitSeason(episodes) {
  const runs = [];
  let last = 0;
  for (const e of [...episodes].sort((a, b) => a.episode_number - b.episode_number)) {
    const at = Date.parse(e.air_date ?? '');
    if (!runs.length || (at && last && at - last > BREAK)) runs.push([]);
    runs.at(-1).push(e);
    if (at) last = at;
  }
  const parts = [];
  for (const run of runs) {
    if (parts.length && (run.length < MIN_PART || parts.at(-1).length < MIN_PART)) parts.at(-1).push(...run);
    else parts.push(run);
  }
  return parts.length > 1 ? parts : [];
}

// У старых сезонов TMDB часто не знает даты. Тогда смотрим на серии и на то, дошёл ли показ до сезона.
function isUpcoming(show, season, now) {
  if (season.air_date) return season.air_date > now;
  const reached = show.last_episode_to_air?.season_number >= season.season_number;
  return !reached && !show.seasons.some((s) => s.season_number > season.season_number && s.air_date && s.air_date <= now);
}

const isOver = (show) => show.status === 'Ended' || show.status === 'Canceled';

// Идёт ли показ сейчас. from и to — границы части, если сезон разделён.
function isAiring(show, season, now, from = 0, to = Infinity) {
  const here = (e) => e?.season_number === season.season_number && e.episode_number >= from && e.episode_number <= to;
  if (isUpcoming(show, season, now)) return true;
  if (here(show.next_episode_to_air)) return true;
  const last = show.last_episode_to_air;
  if (!here(last) || last.episode_type === 'finale' || isOver(show)) return false;
  // Дату следующей серии TMDB узнаёт не сразу, поэтому после свежей серии ещё ждём.
  return Date.parse(now) - Date.parse(last.air_date) < 30 * DAY;
}

const isPlainName = (name, title) => !cyrillic(name) || /^(сезон\s*\d+|\d+\S*\s+сезон)$/i.test(name) || name === title;

export function readShow(show, episodes, now) {
  const names = pickTitles(show.name, englishName(show), show.original_name);
  const poster = posterUrl(show.poster_path);
  const seasons = (show.seasons ?? []).filter((s) => s.season_number > 0)
    .map((s) => ({ ...s, air_date: s.air_date || episodes[s.season_number]?.find((e) => e.air_date)?.air_date || null }))
    .sort((a, b) => a.season_number - b.season_number);
  const choice = (x) => ({
    type: 'tv', originalTitle: names.originalTitle, ...x,
    total: x.airing ? 0 : x.total,
    tmdb: { kind: 'tv', id: show.id, season: null, from: null, ...x.tmdb },
  });

  const list = seasons.map((s) => {
    const n = s.season_number;
    const first = n === 1 || seasons.length === 1;
    const own = isPlainName(text(s.name), names.title) ? '' : text(s.name);
    const title = first ? names.title : `${names.title}: ${own || `сезон ${n}`}`;
    const image = posterUrl(s.poster_path) || poster;
    const whole = choice({
      label: `Сезон ${n}${own ? `: ${own}` : ''}`, title, poster: image, year: yearOf(s.air_date), total: s.episode_count,
      start: s.air_date, size: s.episode_count, // Для сверки при импорте: total у выходящего сезона обнуляется.
      upcoming: isUpcoming(show, s, now), airing: isAiring(show, s, now), tmdb: { season: n },
    });
    const parts = splitSeason(episodes[n] ?? []).map((part, i, all) => {
      const from = part[0].episode_number;
      const to = part.at(-1).episode_number;
      const start = part[0].air_date;
      const airing = start > now || isAiring(show, s, now, from, i === all.length - 1 ? Infinity : to)
        || part.some((e) => e.air_date > now);
      return choice({
        label: `Часть ${i + 1}`, title: i ? `${title}${first ? ':' : ','} часть ${i + 1}` : title, poster: image,
        year: yearOf(start), total: part.length, start, size: part.length, range: [from, to], upcoming: start > now, airing, tmdb: { season: n, from },
      });
    });
    return { ...whole, parts };
  });

  const special = (show.seasons ?? []).find((s) => s.season_number === 0 && s.episode_count > 0);
  return {
    id: show.id,
    ...names,
    year: yearOf(show.first_air_date),
    poster,
    seasons: list,
    special: special ? choice({
      type: 'special', label: 'Спецвыпуски', title: `${names.title}: спецвыпуски`, poster: posterUrl(special.poster_path) || poster,
      year: yearOf(special.air_date), total: special.episode_count, airing: false, tmdb: { season: 0 },
    }) : null,
    whole: choice({
      label: 'Весь сериал одной записью', title: names.title, poster, year: yearOf(show.first_air_date), count: list.length,
      total: seasons.reduce((sum, s) => sum + s.episode_count, 0),
      start: seasons[0]?.air_date ?? null, size: seasons.reduce((sum, s) => sum + s.episode_count, 0),
      airing: !isOver(show), // Между арками показ стоит, но сериал не закончен.
    }),
  };
}

// ---------- Что уже есть в списке ----------

const sameShow = (a, b) => a && a.kind === b.kind && a.id === b.id;
// Запись a целиком включает b: сериал включает сезоны, сезон — свои части. Спецвыпуски отдельно.
const covers = (a, b) => (a.season === b.season && (a.from === b.from || a.from === null)) || (a.season === null && b.season !== 0);

export const entriesOf = (items, kind, id) => items.filter((x) => sameShow(x.tmdb, { kind, id }));

// inside: выбранное уже есть в списке; parts: есть только его части, целиком вышел бы дубль.
export function findAdded(items, ref) {
  const own = entriesOf(items, ref.kind, ref.id);
  const inside = own.find((x) => covers(x.tmdb, ref));
  return { inside: inside ?? null, parts: inside ? [] : own.filter((x) => covers(ref, x.tmdb)) };
}

// ---------- Обновление сохранённых записей ----------

// Условия TMDB не разрешают хранить данные дольше полугода; незаконченный показ проверяем раз в день.
export const needsRefresh = (x, now) => Boolean(x.tmdb)
  && now - x.checkedAt > (x.total || x.type === 'movie' ? 150 : 1) * DAY;

export function refreshItem(item, found, now) {
  const next = { ...item, checkedAt: now };
  if (!found) return next;
  Object.assign(next, { title: found.title, originalTitle: found.originalTitle, year: found.year || item.year, poster: found.poster || item.poster });
  // Просмотренное не растёт само, а показ, который снова пошёл, не стирает известное число серий.
  if ((!item.total || item.status !== 'completed') && found.total >= item.watched) next.total = found.total || item.total;
  return next;
}

export function findChoice(show, ref) {
  if (ref.season === null) return show.whole;
  if (ref.season === 0) return show.special;
  const season = show.seasons.find((s) => s.tmdb.season === ref.season);
  return ref.from === null ? season : season?.parts.find((p) => p.tmdb.from === ref.from);
}

// Возвращает обновлённые записи. Останавливается без шума, если нет сети или ключ не подошёл.
export async function refreshItems(client, items, now = Date.now(), limit = 20) {
  const groups = Map.groupBy(items.filter((x) => needsRefresh(x, now)), (x) => `${x.tmdb.kind}/${x.tmdb.id}`);
  const done = [];
  for (const group of [...groups.values()].slice(0, limit)) {
    const { kind, id } = group[0].tmdb;
    try {
      const data = kind === 'tv' ? await loadShow(client, id, undefined, new Date(now)) : await loadMovie(client, id);
      done.push(...group.map((x) => refreshItem(x, kind === 'tv' ? findChoice(data, x.tmdb) : data, now)));
    } catch (e) {
      if (e.kind !== 'missing') break;
      done.push(...group.map((x) => refreshItem(x, null, now)));
    }
  }
  return done;
}
