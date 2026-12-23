// Модель библиотеки: чистые функции без DOM и хранилища.

export const STATUSES = [
  { id: 'watching', label: 'Смотрю' },
  { id: 'planned', label: 'Запланировано' },
  { id: 'rewatching', label: 'Пересматриваю' },
  { id: 'completed', label: 'Просмотрено' },
  { id: 'on_hold', label: 'Отложено' },
  { id: 'dropped', label: 'Брошено' },
];

export const TYPES = [
  { id: 'tv', label: 'Сериал' },
  { id: 'movie', label: 'Фильм' },
  { id: 'ova', label: 'OVA' },
  { id: 'ona', label: 'ONA' },
  { id: 'special', label: 'Спешл' },
];

const has = (list, id) => list.some((x) => x.id === id);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const day = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return '';
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : ''; // 31 февраля не дата
};
const whole = (v, max = 99999) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0;
};

export function today(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

// Даты хранятся как 2026-12-23, в форме показываются как 23.12.2026.
export const formatDate = (iso) => (iso ? iso.split('-').reverse().join('.') : '');

export function parseDate(value) {
  const m = value.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  return m ? day(`${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`) : '';
}

// На цифровой клавиатуре телефона нет точки, поэтому она появляется сама.
export function maskDate(value) {
  const parts = value.split(/\D+/).slice(0, 3);
  for (let i = 0; i < parts.length && i < 2; i += 1) {
    const rest = parts[i].slice(2);
    if (rest) parts[i + 1] = rest + (parts[i + 1] ?? '');
    parts[i] = parts[i].slice(0, 2);
    if (parts.length > i + 1 && parts[i].length === 1) parts[i] = `0${parts[i]}`;
  }
  if (parts[2]) parts[2] = parts[2].slice(0, 4);
  return parts.join('.');
}

// left: записи Shikimori, которые импорт не добавил. lastImport нужен, чтобы отменить импорт.
// deleted: время удаления по ID; отметки `left-<id>` и `import` убирают записи из left и сам импорт.
// undone: какие из отметок оставила отмена импорта, а не пользователь.
export const emptyLibrary = () => ({ version: 1, items: [], deleted: {}, undone: {}, left: [], lastImport: null });

// Части записи, которые правит пользователь. У каждой своё время правки, чтобы правки с разных устройств не стирали друг друга.
export const PARTS = {
  progress: ['status', 'watched', 'rewatches', 'startedAt', 'finishedAt'],
  score: ['score'],
  note: ['note'],
};

export const leftMark = (x) => `left-${x.shikimoriId}`;

// Когда запись в последний раз правили или добавляли. Удаление раньше этого времени на неё не действует.
export const aliveAt = (x) => Math.max(x.updatedAt, x.addedAt ?? 0);

// Приводит запись к известному виду. 0 в total/score/year означает «неизвестно».
export function normalizeItem(raw, now = Date.now()) {
  const total = whole(raw.total);
  const watched = whole(raw.watched);
  const t = raw.tmdb;
  const updatedAt = whole(raw.updatedAt, Number.MAX_SAFE_INTEGER) || now;
  return {
    id: text(raw.id) || crypto.randomUUID(),
    title: text(raw.title) || 'Без названия',
    originalTitle: text(raw.originalTitle),
    type: has(TYPES, raw.type) ? raw.type : 'tv',
    year: whole(raw.year, 9999),
    poster: /^https:\/\//.test(raw.poster) ? raw.poster : '',
    status: has(STATUSES, raw.status) ? raw.status : 'planned',
    watched: total ? Math.min(watched, total) : watched,
    total,
    score: whole(raw.score, 10),
    rewatches: whole(raw.rewatches),
    note: text(raw.note),
    startedAt: day(raw.startedAt),
    finishedAt: day(raw.finishedAt),
    // Сезон хранится отдельно: в TMDB все сезоны лежат внутри одного сериала. null — сериал целиком.
    // from — первая серия части, если TMDB склеил несколько сезонов в один.
    tmdb: t && whole(t.id) && (t.kind === 'tv' || t.kind === 'movie')
      ? { kind: t.kind, id: whole(t.id, Number.MAX_SAFE_INTEGER), season: t.season == null ? null : whole(t.season), from: whole(t.from) || null }
      : null,
    checkedAt: whole(raw.checkedAt, Number.MAX_SAFE_INTEGER), // Когда данные сверялись с TMDB.
    shikimoriId: whole(raw.shikimoriId, Number.MAX_SAFE_INTEGER) || null,
    createdAt: whole(raw.createdAt, Number.MAX_SAFE_INTEGER) || now,
    updatedAt,
    addedAt: whole(raw.addedAt, Number.MAX_SAFE_INTEGER), // Когда запись добавил импорт или восстановление; 0 — не они.
    edits: Object.fromEntries(Object.keys(PARTS).map((p) => [p, whole(raw.edits?.[p], Number.MAX_SAFE_INTEGER) || updatedAt])),
  };
}

export const LEFT_REASONS = ['count', 'seasons', 'special', 'date', 'double', 'missing'];

function normalizeLeft(raw) {
  const { shikimoriId, title, originalTitle, type, year, total, status, watched, score, rewatches, note, createdAt, updatedAt, addedAt } = normalizeItem(raw);
  return {
    shikimoriId, title, originalTitle, type, year, total, status, watched, score, rewatches, note, createdAt, updatedAt, addedAt,
    reason: LEFT_REASONS.includes(raw.reason) ? raw.reason : 'missing',
    found: whole(raw.found), // Число серий в TMDB, если запись не добавлена из-за него.
  };
}

const times = (raw) => Object.fromEntries(Object.entries(raw ?? {}).filter(([, at]) => Number.isFinite(at)));
export const uniqueBy = (list, key) => [...new Map(list.map((x) => [x[key], x])).values()];

function normalizeImport(raw) {
  if (!raw || !Number.isFinite(raw.at) || !Array.isArray(raw.ids)) return null;
  return { at: raw.at, ids: raw.ids.map(text).filter(Boolean), left: (raw.left ?? []).map((x) => whole(x)).filter(Boolean), restored: times(raw.restored) };
}

export function normalizeLibrary(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) {
    throw new Error('Это не файл библиотеки аниме');
  }
  if (raw.version > 1) throw new Error('Файл создан более новой версией приложения');
  const items = raw.items.filter((x) => x && typeof x === 'object').map((x) => normalizeItem(x));
  const left = (Array.isArray(raw.left) ? raw.left : []).filter((x) => x && typeof x === 'object').map(normalizeLeft).filter((x) => x.shikimoriId);
  return {
    version: 1, items: uniqueBy(items, 'id'), deleted: times(raw.deleted), undone: times(raw.undone), left: uniqueBy(left, 'shikimoriId'), lastImport: normalizeImport(raw.lastImport),
  };
}

export function putItem(lib, item) {
  const deleted = { ...lib.deleted };
  delete deleted[item.id];
  const exists = lib.items.some((x) => x.id === item.id);
  const items = exists ? lib.items.map((x) => (x.id === item.id ? item : x)) : [...lib.items, item];
  return { ...lib, items, deleted };
}

export function removeItem(lib, id, now = Date.now()) {
  const old = lib.items.find((x) => x.id === id);
  return { ...lib, items: lib.items.filter((x) => x.id !== id), deleted: { ...lib.deleted, [id]: Math.max(now, old ? aliveAt(old) : 0) } };
}

// Пользователь убрал запись из отдельного списка. Отметка от отмены импорта или загрузки копии этого не значит.
export const isDismissed = (lib, x) => Boolean(lib.deleted[leftMark(x)]) && lib.undone?.[leftMark(x)] !== lib.deleted[leftMark(x)];

// ids: какие записи Shikimori убрать из отдельного списка. Отметка не даёт им вернуться с другого устройства и при новом импорте.
export function removeLeft(lib, ids, now = Date.now()) {
  const gone = new Set(ids);
  const deleted = { ...lib.deleted };
  const undone = { ...lib.undone };
  for (const x of lib.left.filter((o) => gone.has(o.shikimoriId))) {
    deleted[leftMark(x)] = Math.max(now, x.addedAt ?? 0);
    delete undone[leftMark(x)];
  }
  return { ...lib, deleted, undone, left: lib.left.filter((x) => !gone.has(x.shikimoriId)) };
}

// Возвращает убранное на прежние места. before: отдельный список до удаления.
export function restoreLeft(lib, before, ids, now = Date.now()) {
  const here = new Set(lib.left.map((x) => x.shikimoriId));
  const added = new Set(lib.items.map((x) => x.shikimoriId));
  const back = new Map(before.filter((x) => ids.includes(x.shikimoriId) && !here.has(x.shikimoriId) && !added.has(x.shikimoriId))
    .map((x) => [x.shikimoriId, { ...x, addedAt: Math.max(now, (lib.deleted[leftMark(x)] ?? 0) + 1) }]));
  const deleted = { ...lib.deleted };
  const undone = { ...lib.undone };
  for (const x of back.values()) { delete deleted[leftMark(x)]; delete undone[leftMark(x)]; }
  const place = new Map(before.map((x, i) => [x.shikimoriId, i]));
  const left = [...lib.left, ...back.values()].sort((a, b) => (place.get(a.shikimoriId) ?? Infinity) - (place.get(b.shikimoriId) ?? Infinity) || 0);
  return { ...lib, deleted, undone, left };
}

export function changeStatus(item, status, now = new Date()) {
  if (status === item.status) return item;
  const next = { ...item, status, updatedAt: now.getTime() };
  if (status === 'watching' && !next.startedAt) next.startedAt = today(now);
  if (status === 'rewatching') next.watched = 0;
  if (status === 'completed') {
    if (item.status === 'rewatching') next.rewatches += 1;
    if (next.total) next.watched = next.total;
    if (!next.finishedAt) next.finishedAt = today(now);
  }
  return next;
}

// Черновик формы. base: статус, от которого считается автозаполнение.
// auto: подставленные поля и их прежние значения, чтобы вернуть их при другом выборе.
export const createDraft = (item) => ({ item: { ...item }, base: item.status, auto: {} });

const AUTO = ['watched', 'rewatches', 'startedAt', 'finishedAt'];
const changes = (before, after) =>
  Object.fromEntries(AUTO.filter((k) => before[k] !== after[k]).map((k) => [k, before[k]]));

export function editDraft(draft, field, value) {
  const { [field]: _, ...auto } = draft.auto;
  return { ...draft, item: { ...draft.item, [field]: value }, auto };
}

export function setDraftStatus(draft, status, now = new Date()) {
  if (status === draft.item.status) return draft;
  const before = { ...draft.item, ...draft.auto };
  const item = { ...changeStatus({ ...before, status: draft.base }, status, now), status };
  if (status === 'completed' && item.total) item.watched = item.total;
  return { ...draft, item, auto: changes(before, item) };
}

// Плюс, минус и ввод числа серий. value может выйти за границы: это тоже нажатие.
export function setDraftWatched(draft, value, now = new Date()) {
  const { item: old, base } = draft;
  const wanted = Math.floor(Number(value)) || 0;
  const { watched: _, ...auto } = draft.auto;
  let item = { ...old, watched: Math.max(0, Math.min(old.total || 99999, wanted)) };

  if (wanted < old.watched && old.status === 'completed') {
    return { item: { ...item, ...auto, status: 'watching' }, base: 'watching', auto: {} };
  }
  if (wanted <= old.watched || old.status === 'completed') return { item, base, auto };

  if (item.status !== 'watching' && item.status !== 'rewatching') item = changeStatus(item, 'watching', now);
  if (!item.total || item.watched < item.total) return { item, base: item.status, auto: {} };
  const done = changeStatus(item, 'completed', now);
  return { item: done, base: item.status, auto: changes(item, done) };
}

const SORTS = {
  updated: (a, b) => b.updatedAt - a.updatedAt,
  title: (a, b) => a.title.localeCompare(b.title, 'ru'),
  score: (a, b) => b.score - a.score || a.title.localeCompare(b.title, 'ru'),
  year: (a, b) => b.year - a.year || a.title.localeCompare(b.title, 'ru'),
};

const fold = (s) => s.toLowerCase().replaceAll('ё', 'е');

// Поиск идёт по всем статусам сразу, без запроса показывается один статус.
export function selectItems(lib, { status, query = '', sort = 'updated' }) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return lib.items
    .filter((x) => {
      if (!words.length) return x.status === status;
      const hay = fold(`${x.title} ${x.originalTitle}`);
      return words.every((w) => hay.includes(w));
    })
    .sort(SORTS[sort] ?? SORTS.updated);
}
