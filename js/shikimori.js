// Импорт из Shikimori: чтение списка, сверка с TMDB, план изменений. Без DOM и хранилища.
import { aliveAt, isDismissed, leftMark, normalizeItem } from './library.js';
import { findAdded, loadMovie, loadShow, movieChoice, searchTitles } from './tmdb.js';

const API = 'https://shikimori.io/api';
const TABLE = 'https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json';
const DAY = 86_400_000;
const PAGE = 50; // Больше GraphQL не отдаёт.

// kind: 'nick' (нет такого), 'closed' (список закрыт или пуст), 'offline', 'server'.
export class ShikimoriError extends Error {
  constructor(kind, message = kind) {
    super(message);
    this.kind = kind;
  }
}

const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

async function getJson(url, options, pause = 2000, retry = true) {
  try {
    const response = await fetch(url, options);
    if (response.status === 429 && retry) {
      await wait(pause);
      options.signal?.throwIfAborted();
      return await getJson(url, options, pause, false);
    }
    if (response.status === 404) throw new ShikimoriError('nick');
    if (response.status === 401 || response.status === 403) throw new ShikimoriError('closed');
    if (!response.ok) throw new ShikimoriError('server', `Ответ ${response.status}`);
    return await response.json();
  } catch (e) {
    if (e.name === 'AbortError' || e instanceof ShikimoriError) throw e;
    throw new ShikimoriError('offline');
  }
}

// ---------- Список ----------

const KINDS = { movie: 'movie', ova: 'ova', ona: 'ona', special: 'special', tv_special: 'special' };
const FIELDS = 'id malId name russian english kind episodes airedOn{date year}';

const entryOf = (rate, anime) => ({
  shikimoriId: rate.target_id,
  malId: Number(anime?.malId) || rate.target_id,
  title: anime?.russian || anime?.name || `Shikimori № ${rate.target_id}`,
  originalTitle: anime?.english || anime?.name || '',
  names: [anime?.russian, anime?.english, anime?.name].filter(Boolean),
  type: KINDS[anime?.kind] ?? 'tv',
  start: anime?.airedOn?.date ?? null,
  year: anime?.airedOn?.year ?? 0,
  total: anime?.episodes ?? 0,
  status: rate.status,
  watched: rate.episodes ?? 0,
  score: rate.score ?? 0,
  rewatches: rate.rewatches ?? 0,
  note: rate.text ?? '',
  createdAt: Date.parse(rate.created_at) || 0,
  updatedAt: Date.parse(rate.updated_at) || 0,
});

// Запросы идут по одному с паузой: Shikimori разрешает 90 в минуту.
export async function loadList(nick, signal, pause = 700) {
  const user = await getJson(`${API}/users/${encodeURIComponent(nick)}?is_nickname=1`, { signal });
  const rates = await getJson(`${API}/v2/user_rates?user_id=${Number(user.id)}&target_type=Anime`, { signal });
  if (!Array.isArray(rates) || !rates.length) throw new ShikimoriError('closed');
  const unique = [...new Map(rates.map((r) => [r.target_id, r])).values()];
  const animes = new Map();
  for (let i = 0; i < unique.length; i += PAGE) {
    await wait(pause);
    const ids = unique.slice(i, i + PAGE).map((r) => Number(r.target_id)).join(',');
    const answer = await getJson(`${API}/graphql`, {
      signal, method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: `{animes(ids:"${ids}",limit:${PAGE},censored:false){${FIELDS}}}` }),
    });
    if (!answer.data?.animes) throw new ShikimoriError('server', 'Нет данных об аниме');
    for (const a of answer.data.animes) animes.set(Number(a.id), a);
  }
  return unique.map((r) => entryOf(r, animes.get(r.target_id)));
}

// Таблица соответствий MyAnimeList и TMDB. Номер сезона в ней бывает неверным, берём только ID.
export async function loadTable(signal) {
  const rows = await getJson(TABLE, { signal });
  const table = new Map();
  for (const x of rows) {
    if (!x.mal_id || !x.themoviedb_id) continue;
    table.set(x.mal_id, { tv: x.themoviedb_id.tv ?? null, movies: [x.themoviedb_id.movie ?? []].flat(), special: x.season?.tmdb === 0 });
  }
  return table;
}

// ---------- Сверка ----------

const near = (a, b) => Boolean(a && b) && Math.abs(Date.parse(a) - Date.parse(b)) <= 7 * DAY; // Первую серию бывает показывают раньше.
const fold = (s) => s.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Ответ сверки: { choice } или { reason, found }.
export function matchShow(entry, show) {
  const { seasons } = show;
  const all = [...seasons.flatMap((s) => [s, ...s.parts]), ...(seasons.length > 1 ? [show.whole] : [])].filter((x) => near(x.start, entry.start));
  const exact = all.find((x) => (entry.total ? x.size === entry.total : x.airing)); // Число серий неизвестно, пока идёт показ.
  if (exact) return { choice: exact };
  if (!all.length) return { reason: 'date', found: 0 };
  let sum = 0;
  for (const s of seasons.slice(seasons.indexOf(all.find((x) => seasons.includes(x))))) {
    sum += s.size;
    if (sum === entry.total) return { reason: 'seasons', found: 0 };
    if (sum > entry.total) break;
  }
  // Часть точнее целого сезона, если началась тогда же.
  const closest = all.find((x) => x.range) ?? all[0];
  return { reason: 'count', found: closest.size };
}

// client: TMDB. Сериал запрашивается один раз, даже если в списке несколько его сезонов.
export function createMatcher(client, table) {
  const shows = new Map();
  const getShow = (id, signal) => {
    if (!shows.has(id)) {
      const request = loadShow(client, id, signal);
      shows.set(id, request);
      request.catch(() => shows.delete(id)); // После сбоя можно повторить.
    }
    return shows.get(id);
  };
  const orNull = (e) => { if (e.kind === 'missing') return null; throw e; };

  async function search(entry, kind, signal) {
    const wanted = new Set(entry.names.map(fold));
    for (const name of entry.names) {
      const found = (await searchTitles(client, name, signal)).anime
        .filter((x) => x.kind === kind && [x.title, x.originalTitle].some((t) => wanted.has(fold(t))));
      if (found.length) return found;
    }
    return [];
  }

  async function matchMovie(entry, row, signal) {
    let found = (await Promise.all((row?.movies ?? []).map((id) => loadMovie(client, id, signal).catch(orNull)))).filter(Boolean);
    if (!found.length) found = (await search(entry, 'movie', signal)).map(movieChoice);
    const same = found.filter((x) => x.year && x.year === entry.year);
    if (same.length === 1 && entry.total <= 1) return { choice: same[0] };
    if (row?.special && !found.length) return { reason: 'special', found: 0 };
    return { reason: found.length ? 'date' : 'missing', found: 0 };
  }

  return async function match(entry, signal) {
    const row = table.get(entry.malId);
    if (entry.type === 'movie') return matchMovie(entry, row, signal);
    if (row?.special) return { reason: 'special', found: 0 };
    const own = row?.tv ? await getShow(row.tv, signal).catch(orNull) : null;
    if (own) return matchShow(entry, own);
    let answer = { reason: 'missing', found: 0 };
    for (const x of (await search(entry, 'tv', signal)).slice(0, 3)) {
      const show = await getShow(x.id, signal).catch(orNull);
      if (!show) continue;
      answer = matchShow(entry, show);
      if (answer.choice) break;
    }
    return answer;
  };
}

const WORKERS = 4;

// results дополняется по ходу: после обрыва повторный вызов продолжит с непроверенных записей.
export async function matchAll(entries, match, results, onStep, signal) {
  const queue = entries.filter((x) => !results.has(x.shikimoriId));
  let failed = null;
  const work = async () => {
    while (queue.length && !failed) {
      const entry = queue.shift();
      try {
        const answer = await match(entry, signal);
        signal?.throwIfAborted();
        results.set(entry.shikimoriId, answer);
        onStep?.(entries.filter((x) => results.has(x.shikimoriId)).length);
      } catch (e) {
        failed ??= e;
      }
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, work));
  if (failed) throw failed;
}

// ---------- План и запись ----------

export const idOf = (entry) => `shikimori-${entry.shikimoriId}`; // Постоянный ID: повторный импорт узнаёт и удалённые записи.

// Уже известные и убранные пользователем записи сверять с TMDB незачем.
export function toMatch(lib, entries) {
  const known = new Set([...lib.items, ...lib.left].map((x) => x.shikimoriId));
  return entries.filter((x) => !known.has(x.shikimoriId) && !isDismissed(lib, x));
}

const itemOf = (entry, choice, now) => normalizeItem({
  ...choice, id: idOf(entry), shikimoriId: entry.shikimoriId, checkedAt: now,
  status: entry.status, watched: entry.watched, score: entry.score, rewatches: entry.rewatches, note: entry.note,
  createdAt: entry.createdAt || now - 1, updatedAt: entry.updatedAt || now - 1, // Раньше времени импорта: так видно правки после него.
}, now);

// Что сделает импорт. Библиотеку не меняет.
export function planImport(lib, entries, results, now = Date.now()) {
  const plan = { added: [], deleted: [], have: [], left: [], leftBefore: [], dismissed: [] };
  const byId = new Map(lib.items.filter((x) => x.shikimoriId).map((x) => [x.shikimoriId, x]));
  const leftIds = new Set(lib.left.map((x) => x.shikimoriId));
  const taken = [];
  for (const entry of entries) {
    const leave = (reason, found = 0) => plan.left.push({ ...entry, reason, found });
    const own = byId.get(entry.shikimoriId);
    if (own) { plan.have.push({ entry, item: own }); continue; }
    if (leftIds.has(entry.shikimoriId)) { plan.leftBefore.push(entry); continue; }
    if (isDismissed(lib, entry)) { plan.dismissed.push(entry); continue; }
    const { choice, reason, found } = results.get(entry.shikimoriId) ?? { reason: 'missing' };
    if (!choice) { leave(reason, found); continue; }
    const same = findAdded(lib.items, choice.tmdb);
    const item = same.inside ?? same.parts[0];
    if (item) { plan.have.push({ entry, item }); continue; }
    const twin = findAdded(taken, choice.tmdb);
    if (twin.inside || twin.parts.length) { leave('double'); continue; }
    const next = itemOf(entry, choice, now);
    taken.push(next);
    // Отмена импорта тоже оставляет отметку, но пользователь эту запись не удалял.
    const at = lib.deleted[next.id];
    (at && lib.undone?.[next.id] !== at ? plan.deleted : plan.added).push(next);
  }
  return plan;
}

export const differs = ({ entry, item }) => entry.status !== item.status || entry.watched !== item.watched;

// restore: ID удалённых записей, которые пользователь отметил.
export function applyImport(lib, plan, restore = new Set(), now = Date.now()) {
  const back = plan.deleted.filter((x) => restore.has(x.id));
  const marks = (list, idOfMark) => list.map((x) => (lib.deleted[idOfMark(x)] ?? 0) + 1);
  // Позже всех прежних отметок об удалении, даже если часы устройства отстают.
  const at = Math.max(now, (lib.deleted.import ?? 0) + 1, ...marks([...plan.added, ...back], (x) => x.id), ...marks(plan.left, leftMark));
  const items = [...plan.added, ...back].map((x) => ({ ...x, addedAt: at }));
  const deleted = { ...lib.deleted };
  const undone = { ...lib.undone };
  const restored = {};
  for (const { id } of back) restored[id] = deleted[id];
  for (const { id } of items) { delete deleted[id]; delete undone[id]; }
  for (const x of plan.left) delete deleted[leftMark(x)];
  return {
    ...lib, deleted, undone, items: [...lib.items, ...items],
    left: [...lib.left, ...plan.left.map(({ names, start, malId, ...x }) => ({ ...x, addedAt: at }))],
    lastImport: { at, ids: items.map((x) => x.id), left: plan.left.map((x) => x.shikimoriId), restored },
  };
}

// Записи, изменённые после импорта, остаются.
export function undoPlan(lib) {
  const { at = 0, ids = [], left = [] } = lib.lastImport ?? {};
  const own = new Set(ids);
  const mine = lib.items.filter((x) => own.has(x.id));
  const removed = mine.filter((x) => aliveAt(x) <= at);
  return { at, removed, kept: mine.length - removed.length, left: lib.left.filter((x) => left.includes(x.shikimoriId)).length };
}

// Отметки ставятся временем импорта: другое устройство уберёт те же записи, но не правки, сделанные после импорта.
export function undoImport(lib) {
  if (!lib.lastImport) return lib;
  const { at, left, restored } = lib.lastImport;
  const gone = new Set(undoPlan(lib).removed.map((x) => x.id));
  const deleted = { ...lib.deleted, import: at };
  const undone = { ...lib.undone };
  for (const id of gone) {
    deleted[id] = at;
    if (!(id in restored)) undone[id] = at;
  }
  for (const id of left) {
    const x = { shikimoriId: id };
    if (!isDismissed(lib, x)) deleted[leftMark(x)] = undone[leftMark(x)] = at;
  }
  return { ...lib, deleted, undone, items: lib.items.filter((x) => !gone.has(x.id)), left: lib.left.filter((x) => !left.includes(x.shikimoriId)), lastImport: null };
}
