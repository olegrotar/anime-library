// Объединение списков с разных устройств. Чистые функции.
// Результат не зависит от порядка и числа объединений, поэтому устройства всегда приходят к одному списку.
import { PARTS, aliveAt, leftMark, normalizeItem } from './library.js';

const BASE = ['title', 'originalTitle', 'type', 'year', 'poster', 'total', 'tmdb'];
const pick = (x, fields) => Object.fromEntries(fields.map((f) => [f, x[f]]));

// JSON с одинаковым порядком полей: годится для сравнения.
const sorted = (x) => (Array.isArray(x) ? x.map(sorted)
  : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x);
const text = (x) => JSON.stringify(sorted(x));

// Более новое значение; при равном времени выбор любой, но на всех устройствах одинаковый.
const newer = (a, atA, b, atB) => (atA === atB ? text(a) >= text(b) : atA > atB) ? a : b;

// Число серий в базе и просмотренное могли прийти с разных устройств. own — число серий там, где отмечали просмотр.
// У просмотренного оно не растёт, а просмотренных серий не бывает больше, чем всех.
function totalFor({ status, watched }, base, own) {
  const total = status === 'completed' ? own || base : base;
  if (total >= watched) return total;
  return own >= watched ? own : 0;
}

function joinItems(a, b) {
  const next = {
    ...a,
    ...newer(pick(a, BASE), a.checkedAt, pick(b, BASE), b.checkedAt),
    checkedAt: Math.max(a.checkedAt, b.checkedAt),
    createdAt: Math.min(a.createdAt, b.createdAt),
    updatedAt: Math.max(a.updatedAt, b.updatedAt),
    addedAt: Math.max(a.addedAt, b.addedAt),
    shikimoriId: a.shikimoriId ?? b.shikimoriId,
    edits: {},
  };
  for (const [part, fields] of Object.entries(PARTS)) {
    const mine = pick(a, fields);
    const won = newer(mine, a.edits[part], pick(b, fields), b.edits[part]);
    Object.assign(next, won);
    next.edits[part] = Math.max(a.edits[part], b.edits[part]);
    if (part === 'progress') next.total = totalFor(next, next.total, (won === mine ? a : b).total);
  }
  return next;
}

// Одно аниме, добавленное на двух устройствах отдельно. Нетронутая запись не стирает заполненную.
const isBlank = { progress: (x) => x.status === 'planned' && !x.watched, score: (x) => !x.score, note: (x) => !x.note };
function joinTwins(keep, other) {
  const next = joinItems(keep, { ...other, id: keep.id });
  for (const [part, fields] of Object.entries(PARTS)) {
    if (isBlank[part](keep) === isBlank[part](other)) continue;
    const filled = isBlank[part](keep) ? other : keep;
    Object.assign(next, pick(filled, fields));
    next.edits[part] += 1; // Чтобы пустая запись не вернулась с устройства, где объединения ещё не было.
    if (part === 'progress') next.total = totalFor(next, next.total, filled.total);
  }
  return next;
}

const refOf = ({ tmdb: t }) => `${t.kind}/${t.id}/${t.season}/${t.from}`;
const fromShikimori = (x) => x.id.startsWith('shikimori-');

function joinAllTwins(items, deleted) {
  const groups = Map.groupBy([...items.values()].filter((x) => x.tmdb), refOf);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => fromShikimori(b) - fromShikimori(a) || (a.id < b.id ? -1 : 1));
    let [keep] = group;
    for (const x of group.slice(1)) {
      if (keep.shikimoriId && x.shikimoriId && keep.shikimoriId !== x.shikimoriId) continue; // На Shikimori это разные аниме.
      keep = joinTwins(keep, x);
      items.delete(x.id);
      deleted[x.id] = Math.max(deleted[x.id] ?? 0, aliveAt(x));
    }
    items.set(keep.id, keep);
  }
}

function joinTimes(a = {}, b = {}) {
  const all = { ...a };
  for (const [id, at] of Object.entries(b)) all[id] = Math.max(at, all[id] ?? 0);
  return all;
}

export function mergeLibraries(a, b) {
  const items = new Map();
  for (const raw of [...a.items, ...b.items]) {
    const x = raw.edits ? raw : normalizeItem(raw);
    const old = items.get(x.id);
    items.set(x.id, old ? joinItems(old, x) : x);
  }
  // Удаление тоже правка: побеждает то, что было позже.
  const deleted = joinTimes(a.deleted, b.deleted);
  for (const [id, at] of Object.entries(deleted)) {
    const x = items.get(id);
    if (!x) continue;
    if (aliveAt(x) > at) delete deleted[id];
    else items.delete(id);
  }
  joinAllTwins(items, deleted);

  const left = new Map();
  for (const x of [...(a.left ?? []), ...(b.left ?? [])]) {
    const old = left.get(x.shikimoriId);
    left.set(x.shikimoriId, old ? newer(old, old.addedAt ?? 0, x, x.addedAt ?? 0) : x);
  }
  for (const x of items.values()) left.delete(x.shikimoriId);
  for (const [id, x] of left) {
    const at = deleted[leftMark(x)];
    if (at === undefined) continue;
    if ((x.addedAt ?? 0) > at) delete deleted[leftMark(x)];
    else left.delete(id);
  }

  const imports = [a.lastImport, b.lastImport].filter((x) => x && x.at > (deleted.import ?? -1));
  const lastImport = imports.length > 1 ? newer(imports[0], imports[0].at, imports[1], imports[1].at) : imports[0] ?? null;
  const undone = Object.fromEntries(Object.entries(joinTimes(a.undone, b.undone)).filter(([id, at]) => deleted[id] === at));
  return { version: 1, items: [...items.values()], deleted, undone, left: [...left.values()], lastImport };
}

const byKey = (list, key) => [...list].sort((x, y) => (x[key] < y[key] ? -1 : 1));
export const sameLibrary = (a, b) => a === b || text({ ...a, items: byKey(a.items, 'id'), left: byKey(a.left, 'shikimoriId') })
  === text({ ...b, items: byKey(b.items, 'id'), left: byKey(b.left, 'shikimoriId') });

export const changedParts = (a, b) => Object.keys(PARTS).filter((p) => PARTS[p].some((f) => a[f] !== b[f]));

// Сохраняет правку из формы. start — запись, какой её видел пользователь: пока форма была открыта,
// с другого устройства могла прийти правка других частей, и она остаётся.
// Время правки всегда позже всего, что уже известно, поэтому отставшие часы её не обесценят.
export function applyEdit(lib, start, draft, now = Date.now()) {
  const current = lib.items.find((x) => x.id === draft.id);
  const base = current ?? draft;
  const at = Math.max(now, aliveAt(base) + 1, ...Object.values(base.edits ?? {}).map((t) => t + 1), (lib.deleted[draft.id] ?? 0) + 1);
  const parts = current && start ? changedParts(start, draft) : Object.keys(PARTS);
  const next = { ...base, updatedAt: at, edits: { ...base.edits } };
  for (const p of parts) {
    Object.assign(next, pick(draft, PARTS[p]));
    next.edits[p] = at;
  }
  if (parts.includes('progress')) next.total = totalFor(next, base.total, draft.total);
  return normalizeItem(next);
}

// Что изменится, если вернуть список из копии.
export function compareCopy(lib, copy) {
  const now = new Map(lib.items.map((x) => [x.id, x]));
  const inCopy = new Set(copy.items.map((x) => x.id));
  return {
    back: copy.items.filter((x) => !now.has(x.id)).length,
    changed: copy.items.filter((x) => now.has(x.id) && changedParts(now.get(x.id), x).length).length,
    gone: lib.items.filter((x) => !inCopy.has(x.id)).length,
    total: copy.items.length,
  };
}

// Список из копии становится самой новой правкой, поэтому его примут все устройства.
export function restoreCopy(lib, copy, now = Date.now()) {
  const all = (x) => [x.updatedAt, x.addedAt ?? 0, ...Object.values(x.edits ?? {})];
  const at = Math.max(now, ...[...lib.items, ...copy.items, ...lib.left, ...copy.left].flatMap(all).map((t) => t + 1), ...Object.values(lib.deleted).map((t) => t + 1), (lib.lastImport?.at ?? 0) + 1);
  const stamp = Object.fromEntries(Object.keys(PARTS).map((p) => [p, at]));
  const known = new Map(lib.items.map((x) => [x.id, x]));
  const items = copy.items.map((x) => {
    const old = known.get(x.id);
    return old && !changedParts(old, x).length ? old : { ...x, addedAt: at, edits: stamp };
  });
  const left = copy.left.map((x) => ({ ...x, addedAt: at }));
  const deleted = { ...lib.deleted, import: at };
  for (const x of lib.items) deleted[x.id] = at;
  for (const x of lib.left) deleted[leftMark(x)] = at;
  for (const x of items) delete deleted[x.id];
  for (const x of left) delete deleted[leftMark(x)];
  const undone = Object.fromEntries(Object.entries(lib.undone ?? {}).filter(([id, t]) => deleted[id] === t));
  for (const x of lib.left) if (deleted[leftMark(x)] === at) undone[leftMark(x)] = at; // Убрала копия, а не пользователь.
  return { version: 1, items, deleted, undone, left, lastImport: null };
}

// Записи, которые изменил пользователь. Обновление данных из TMDB правкой не считается.
export function editedIds(before, after) {
  const old = new Map(before.items.map((x) => [x.id, x]));
  const ids = after.items.filter((x) => {
    const was = old.get(x.id);
    old.delete(x.id);
    return was !== x && (!was || aliveAt(was) !== aliveAt(x) || changedParts(was, x).length);
  }).map((x) => x.id);
  return [...ids, ...old.keys()];
}
