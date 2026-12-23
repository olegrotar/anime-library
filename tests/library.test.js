import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/library.js';

const now = new Date(2026, 0, 2, 3);
const item = (x = {}) => L.normalizeItem({ id: 'a', title: 'А', updatedAt: 10, ...x });
const lib = (items, deleted = {}) => ({ version: 1, items, deleted });

const draft = (x) => L.createDraft(item(x));
const step = (d, by) => L.setDraftWatched(d, d.item.watched + by, now);

test('плюс переводит запланированное, отложенное и брошенное в «Смотрю»', () => {
  for (const status of ['planned', 'on_hold', 'dropped']) {
    const x = step(draft({ status, total: 12 }), 1).item;
    assert.deepEqual([x.status, x.watched, x.startedAt], ['watching', 1, '2026-01-02']);
  }
  assert.equal(step(draft({ status: 'rewatching', total: 12 }), 1).item.status, 'rewatching');
});

test('последняя серия завершает просмотр, минус отменяет завершение', () => {
  let d = step(draft({ status: 'watching', watched: 11, total: 12 }), 1);
  assert.deepEqual([d.item.status, d.item.watched, d.item.finishedAt], ['completed', 12, '2026-01-02']);
  d = step(d, -1);
  assert.deepEqual([d.item.status, d.item.watched, d.item.finishedAt], ['watching', 11, '']);
});

test('единственная серия начинает и завершает просмотр', () => {
  const x = step(draft({ total: 1 }), 1).item;
  assert.deepEqual([x.status, x.startedAt, x.finishedAt], ['completed', '2026-01-02', '2026-01-02']);
});

test('число серий не выходит за границы', () => {
  assert.equal(step(draft({ status: 'watching' }), -1).item.watched, 0);
  const x = step(draft({ status: 'watching', watched: 12, total: 12 }), 1).item;
  assert.deepEqual([x.status, x.watched], ['completed', 12]);
  assert.equal(L.setDraftWatched(draft({ total: 12 }), 500, now).item.watched, 12);
  assert.equal(L.setDraftWatched(draft({ total: 12 }), 'x', now).item.watched, 0);
});

test('при неизвестном числе серий просмотр не завершается, но минус возвращает в «Смотрю»', () => {
  assert.equal(step(draft({ status: 'watching', watched: 1100 }), 1).item.status, 'watching');
  assert.equal(step(draft({ status: 'completed', watched: 1100 }), 1).item.status, 'completed');
  assert.equal(step(draft({ status: 'completed', watched: 1100 }), -1).item.status, 'watching');
});

test('пересмотр начинается с нуля и увеличивает счётчик в конце', () => {
  let d = L.setDraftStatus(draft({ status: 'completed', watched: 1, total: 1, finishedAt: '2020-01-01' }), 'rewatching', now);
  assert.equal(d.item.watched, 0);
  d = step(d, 1);
  assert.deepEqual([d.item.status, d.item.rewatches, d.item.finishedAt], ['completed', 1, '2020-01-01']);
  assert.equal(step(d, -1).item.rewatches, 0);
});

test('перебор статусов в форме не накапливает изменений', () => {
  const start = draft({ status: 'rewatching', watched: 5, total: 12, rewatches: 1 });
  let d = L.setDraftStatus(start, 'completed', now);
  assert.deepEqual([d.item.watched, d.item.rewatches], [12, 2]);
  for (const s of ['dropped', 'completed', 'planned', 'rewatching']) d = L.setDraftStatus(d, s, now);
  assert.deepEqual({ ...d.item, updatedAt: 0 }, { ...start.item, updatedAt: 0 });
});

test('правка поля вручную не отменяется сменой статуса', () => {
  let d = L.setDraftStatus(draft(), 'watching', now);
  d = L.editDraft(d, 'startedAt', '2025-05-05');
  assert.equal(L.setDraftStatus(d, 'dropped', now).item.startedAt, '2025-05-05');
});

test('после серий «Просмотрено» снова ставит все серии', () => {
  let d = L.setDraftStatus(draft({ status: 'completed', watched: 12, total: 12 }), 'rewatching', now);
  d = step(d, 5);
  assert.equal(L.setDraftStatus(d, 'completed', now).item.watched, 12);
});

test('черновик не меняет исходную запись', () => {
  const x = Object.freeze(item({ total: 1 }));
  step(L.createDraft(x), 1);
  assert.equal(x.watched, 0);
});

test('даты: разбор, показ и подстановка точек', () => {
  assert.equal(L.parseDate('5.1.2026'), '2026-01-05');
  assert.equal(L.parseDate('31.02.2026'), '');
  assert.equal(L.parseDate('2026'), '');
  assert.equal(L.formatDate('2026-01-05'), '05.01.2026');
  assert.equal(L.maskDate('23122026'), '23.12.2026');
  assert.equal(L.maskDate('231'), '23.1');
  assert.equal(L.maskDate('1.'), '01.');
  assert.equal(L.maskDate('23.12.20267'), '23.12.2026');
});

test('чужой файл отклоняется, плохие значения очищаются', () => {
  assert.throws(() => L.normalizeLibrary({ foo: 1 }));
  const x = item({ score: 99, watched: 30, total: 12, poster: 'javascript:1', status: 'x', tmdb: { kind: 'tv', id: 1429, season: 2 } });
  assert.deepEqual([x.score, x.watched, x.poster, x.status, x.tmdb.season], [10, 12, '', 'planned', 2]);
});

test('поиск идёт по всем статусам и не различает е и ё', () => {
  const l = lib([item({ title: 'Ёжик в тумане', status: 'dropped' })]);
  assert.equal(L.selectItems(l, { status: 'watching', query: 'ежик' }).length, 1);
  assert.equal(L.selectItems(l, { status: 'watching' }).length, 0);
});
