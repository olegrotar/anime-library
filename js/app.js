import {
  STATUSES, TYPES, createDraft, editDraft, emptyLibrary, formatDate, maskDate, normalizeItem,
  normalizeLibrary, parseDate, putItem, removeItem, selectItems, setDraftStatus, setDraftWatched, today,
} from './library.js';
import { createAdder } from './add.js';
import { createCloud } from './cloud.js';
import { createImporter } from './import.js';
import { applyEdit, editedIds, mergeLibraries } from './merge.js';
import { loadKey, loadLibrary, loadPref, onOtherTabChange, saveLibrary, savePref } from './storage.js';
import { createClient, findAdded, needsRefresh, refreshItems } from './tmdb.js';
import { $, episodes, esc, headOf, icon, labelOf, posterOf } from './ui.js';

const SORTS = [
  { id: 'updated', label: 'Сначала недавние' },
  { id: 'title', label: 'По названию' },
  { id: 'score', label: 'По оценке' },
  { id: 'year', label: 'По году' },
];
const VIEWS = [{ id: 'grid' }, { id: 'rows' }];
const EMPTY = {
  watching: ['Сейчас вы ничего не смотрите', 'Начните что-нибудь из запланированного или добавьте новое аниме.'],
  planned: ['Планов пока нет', 'Добавьте аниме, которое хотите посмотреть.'],
  rewatching: ['Вы ничего не пересматриваете', 'Поставьте этот статус, когда вернётесь к любимому аниме.'],
  completed: ['Пока ничего не просмотрено', 'Аниме появится здесь, когда вы отметите последнюю серию.'],
  on_hold: ['Ничего не отложено', 'Сюда попадёт то, что вы поставите на паузу.'],
  dropped: ['Ничего не брошено', 'Сюда попадёт то, что вы решите не досматривать.'],
};

const root = document.documentElement;
const picker = $('picker');
const editor = $('editor');
const snack = $('snack');
const search = $('q');
const wide = () => innerWidth >= 600;
const savedChoice = (name, list) => {
  const id = loadPref(name, list[0].id);
  return list.some((x) => x.id === id) ? id : list[0].id;
};

let library = emptyLibrary();
let readable = false; // Не прочитали данные — не перезаписываем их.
let status = savedChoice('status', STATUSES);
let sort = savedChoice('sort', SORTS);
let view = savedChoice('view', VIEWS);
let draft = null;
let opened = null; // Запись, какой её показала форма.

// ---------- Данные ----------

function reload() {
  try {
    library = loadLibrary();
    readable = true;
  } catch {
    library = emptyLibrary();
    readable = false;
  }
  render();
}

// fromCloud: список пришёл из синхронизации, отправлять его обратно не нужно.
function commit(next, fromCloud = false) {
  if (!readable) return false;
  try {
    saveLibrary(next);
  } catch (e) {
    say(`Не удалось сохранить изменения: ${e.message}`);
    return false;
  }
  const ids = fromCloud ? [] : editedIds(library, next);
  library = next;
  render();
  if (!fromCloud) cloud.changed(ids);
  return true;
}

// Изменение без участия пользователя: фокус остаётся, где был.
function commitQuietly(next, fromCloud = false) {
  const focused = document.activeElement?.dataset?.open;
  if (!commit(next, fromCloud)) return false;
  if (focused) document.querySelector(`[data-open="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  return true;
}

let snackTimer;
function say(message, undo) {
  clearTimeout(snackTimer);
  if (snack.matches(':popover-open')) snack.hidePopover();
  snack.showPopover(); // Верхний слой: видно и поверх открытой формы.
  snack.innerHTML = `<span>${esc(message)}</span>${undo ? '<button class="btn text st" type="button">Отменить</button>' : ''}`;
  if (undo) snack.lastChild.onclick = () => { snack.hidePopover(); undo(); };
  snackTimer = setTimeout(() => snack.hidePopover(), 6000);
}

// saved: запись после правки, которую отменяют. Правки с других устройств отмена не трогает.
const undoTo = (item, saved = null) => () => {
  if (commit(putItem(library, applyEdit(library, saved, item)))) focusItem(item.id);
};

// ---------- Список ----------

const scoreOf = (x, kind = '') => (x.score
  ? `<span class="score ${kind}" role="img" aria-label="Оценка ${x.score}">${icon('star')}<span class="num">${x.score}</span></span>`
  : `<span class="score ${kind}"></span>`);
const barOf = (x) => `<div class="bar" aria-hidden="true"><i style="width:${(x.watched / x.total) * 100}%"></i></div>`;
const isStarted = (x) => x.watched > 0 && x.status !== 'completed' && x.status !== 'planned';
const progressOf = (x) => `${x.watched} / ${x.total || '?'}`;
const openerOf = (x) => `<button class="open" type="button" data-open="${esc(x.id)}"><span class="title">${esc(x.title)}</span></button>`;

function cardOf(x, showStatus) {
  const started = isStarted(x);
  const count = started ? progressOf(x)
    : x.type !== 'movie' && x.total ? episodes(x.total) : labelOf(TYPES, x.type);
  const bar = !started ? '' : x.total ? barOf(x) : '<div class="bar none"></div>';
  return `<li class="item"><div class="wrap">${posterOf(x)}</div>${bar}${openerOf(x)}
    <div class="meta line num"><span>${count}</span>${scoreOf(x)}</div>
    ${showStatus ? `<div class="meta">${labelOf(STATUSES, x.status)}</div>` : ''}</li>`;
}

function rowOf(x, showStatus) {
  const started = isStarted(x);
  const bar = started && x.total ? barOf(x) : '';
  const count = started ? progressOf(x) : x.total && x.type !== 'movie' ? episodes(x.total) : '';
  const info = [labelOf(TYPES, x.type), x.year, showStatus && labelOf(STATUSES, x.status)].filter(Boolean).join(' · ');
  return `<li class="item">${posterOf(x)}<div class="body"><div>${openerOf(x)}<div class="meta">${info}</div></div>
    <div class="prog ${bar ? '' : 'none'}">${bar}<span class="meta num">${count}</span>${scoreOf(x, 'slim')}</div></div>
    ${scoreOf(x, 'wide')}</li>`;
}

const emptyOf = (name, title, hint) => `<li class="empty"><i>${icon(name)}</i><h2>${title}</h2><p>${hint}</p></li>`;
const countOf = (id) => library.items.filter((x) => x.status === id).length;

$('statuses').innerHTML = STATUSES.map((s) => `<button class="dest" type="button" data-status="${s.id}">
  <span class="pill st">${icon(s.id)}<span class="lbl2">${s.label}</span><span class="n num"></span></span>
  <span class="lbl1">${s.label}</span></button>`).join('');

function render() {
  const query = search.value.trim();
  const items = selectItems(library, { status, query, sort });
  const name = labelOf(STATUSES, status);

  for (const b of $('statuses').children) {
    const id = b.dataset.status;
    const n = b.querySelector('.n');
    n.textContent = n.dataset.n = countOf(id);
    b.setAttribute('aria-label', `${labelOf(STATUSES, id)}, ${countOf(id)}`);
    if (id === status && !query) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  $('status-btn').innerHTML = `<span>${name}</span><span class="n num">${countOf(status)}</span>${icon('down')}`;
  $('status-btn').setAttribute('aria-label', `Статус: ${name}, ${countOf(status)}`);
  $('heading').innerHTML = `${query ? 'Найдено' : name} <span class="num">${items.length}</span>`;
  $('sort-btn').innerHTML = `${icon('sort')}<span>${labelOf(SORTS, sort)}</span>`;
  $('sort-btn').setAttribute('aria-label', `Сортировка: ${labelOf(SORTS, sort)}`);
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', b.dataset.view === view);
  $('clear').hidden = !search.value;

  const list = $('list');
  list.className = items.length ? view : '';
  root.classList.toggle('is-empty', !items.length);
  if (items.length) list.innerHTML = items.map((x) => (view === 'grid' ? cardOf : rowOf)(x, Boolean(query))).join('');
  else if (!readable) list.innerHTML = emptyOf('close', 'Не удалось прочитать список', 'Изменения отключены, чтобы не потерять сохранённые данные.');
  else if (query) list.innerHTML = emptyOf('search', 'Ничего не нашлось', 'В вашем списке нет такого аниме. Проверьте название или добавьте его.');
  else list.innerHTML = emptyOf(status, ...EMPTY[status]);
}

// Список перерисовывается целиком, поэтому фокус возвращаем сами.
function focusItem(id) {
  const target = document.querySelector(`[data-open="${CSS.escape(id)}"]`) ?? $('list').querySelector('.open');
  (target ?? [$('status-btn'), $('statuses').querySelector('[aria-current]')].find((x) => x?.offsetParent))?.focus();
}

// Постер не загрузился: остаётся первая буква названия.
document.addEventListener('error', (e) => { if (e.target.matches?.('.poster img')) e.target.remove(); }, true);

// ---------- Поиск ----------

function setSearching() {
  root.classList.toggle('searching', Boolean(search.value.trim()) || (!wide() && root.classList.contains('searching')));
}

function clearSearch() {
  search.value = '';
  setSearching();
  render();
}

function endSearch() {
  root.classList.remove('searching');
  clearSearch();
}

search.addEventListener('input', () => { setSearching(); render(); scrollTo(0, 0); });
search.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  endSearch();
  if (!wide()) $('open-search').focus();
});

// ---------- Выбор из списка: шторка на телефоне, меню на широком экране ----------

let onPick;
function openPicker(button, title, options, selected, pick) {
  const menu = wide();
  const role = selected ? 'menuitemradio' : 'menuitem';
  onPick = pick;
  picker.classList.toggle('menu', menu);
  picker.style.cssText = '';
  $('picker-title').textContent = title;
  $('options').innerHTML = options.map((o) => `<button class="opt st" type="button" role="${role}" data-id="${o.id}"
    ${selected ? `aria-checked="${o.id === selected}"` : ''}>${icon(o.icon ?? 'check')}<span>${o.label}</span>${
  o.count == null ? '' : `<span class="n num">${o.count}</span>`}</button>`).join('');
  picker.classList.toggle('ticks', !options[0].icon);
  picker.showModal();
  if (menu) { // Ширина без полосы прокрутки: иначе меню заходит под неё, сжимается и переносит строки.
    const r = button.getBoundingClientRect();
    picker.style.left = `${Math.max(8, Math.min(r.left, root.clientWidth -picker.offsetWidth - 8))}px`;
    picker.style.top = `${r.bottom + 4}px`;
  }
  (picker.querySelector('[aria-checked=true]') ?? picker.querySelector('.opt')).focus();
}

picker.addEventListener('click', (e) => {
  const option = e.target.closest('.opt');
  if (option) {
    picker.close();
    onPick(option.dataset.id);
  } else if (e.target === picker) {
    const r = picker.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) picker.close();
  }
});
picker.addEventListener('keydown', (e) => {
  const all = [...picker.querySelectorAll('.opt')];
  const i = all.indexOf(document.activeElement);
  const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: -1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  all.at(next % all.length).focus();
});

let dragFrom = null;
picker.addEventListener('pointerdown', (e) => {
  if (picker.classList.contains('menu') || !e.target.closest('.handle, h2')) return;
  dragFrom = e.clientY;
  picker.setPointerCapture(e.pointerId);
});
picker.addEventListener('pointermove', (e) => {
  if (dragFrom !== null) picker.style.transform = `translateY(${Math.max(0, e.clientY - dragFrom)}px)`;
});
for (const type of ['pointerup', 'pointercancel']) {
  picker.addEventListener(type, (e) => {
    if (dragFrom === null) return;
    const far = type === 'pointerup' && e.clientY - dragFrom > 80;
    dragFrom = null;
    picker.style.transform = '';
    if (far) picker.close();
  });
}

// ---------- Форма ----------

const chipsOf = (field, label, options) => `<div class="${field === 'score' ? 'scores' : 'chips'}" role="radiogroup" aria-label="${label}">${
  options.map((o) => `<button class="chip st num" type="button" role="radio" data-field="${field}" data-value="${o.id}">${o.icon ?? ''}${o.label}</button>`).join('')}</div>`;
const dateOf = (name, label) => `<label class="field"><span>${label}</span><input name="${name}" inputmode="numeric" placeholder="дд.мм.гггг" autocomplete="off" aria-describedby="${name}-error"><small id="${name}-error">Нужна дата: дд.мм.гггг</small></label>`;

// back: форма открыта из поиска, запись новая; функция возвращает к выбору.
let goBack = null;
function openEditor(item, back = null) {
  if (!readable || !item) return;
  goBack = back;
  draft = createDraft(item);
  opened = item;
  const save = back ? 'Добавить' : 'Сохранить';
  const movie = item.type === 'movie';
  const facts = [labelOf(TYPES, item.type), item.year, !movie && (item.total ? episodes(item.total) : 'выходит')];
  editor.innerHTML = `<form novalidate>
  <div class="ed-top">
    ${back ? `<button class="icon-btn back-b st" type="button" data-action="backToSearch" aria-label="Назад">${icon('back')}</button>` : ''}
    <button class="icon-btn close st" type="button" data-action="closeEditor" aria-label="Закрыть">${icon('close')}</button>
    <h2 id="editor-title" tabindex="-1" autofocus>${back ? 'Добавить в список' : 'Изменить запись'}</h2>
    <button class="btn text save st">${save}</button>
  </div>
  <div class="ed-body">
    ${headOf(item, facts)}
    ${movie ? '' : `<div><div class="lab">Просмотрено серий</div><div class="eps">
      <button class="icon-btn st" type="button" data-step="-1" aria-label="Меньше на одну">${icon('minus')}</button>
      <div class="field"><input class="num" name="watched" type="number" min="0" inputmode="numeric" aria-label="Просмотрено серий"></div>
      <button class="icon-btn st" type="button" data-step="1" aria-label="Больше на одну">${icon('add')}</button>
      <span class="of num">из ${item.total || '?'}</span></div>
      ${item.total || !item.tmdb ? '' : '<p class="help">Число серий появится само, когда показ закончится</p>'}</div>`}
    <div><div class="lab">Статус</div>${chipsOf('status', 'Статус', STATUSES.map((s) => ({ ...s, icon: icon(s.id) })))}</div>
    <div><div class="lab"><span>Оценка</span><button id="no-score" class="btn text st" type="button" data-action="clearScore">Убрать оценку</button></div>
      ${chipsOf('score', 'Оценка', Array.from({ length: 10 }, (_, i) => ({ id: i + 1, label: i + 1 })))}</div>
    <div class="two">${dateOf('startedAt', 'Начато')}${dateOf('finishedAt', 'Закончено')}
      <label class="field"><span>Пересмотров</span><input name="rewatches" type="number" min="0" inputmode="numeric"></label></div>
    <label class="field"><span>Заметка</span><textarea name="note" rows="2">${esc(item.note)}</textarea></label>
    ${back ? '' : `<button class="btn text danger del-in st" type="button" data-action="remove">${icon('del')}Удалить из списка</button>`}
  </div>
  <div class="ed-foot">
    ${back ? '' : `<button class="btn text danger st" type="button" data-action="remove">${icon('del')}Удалить</button>`}
    <div class="grow"></div>
    <button class="btn text st" type="button" data-action="closeEditor">Отмена</button>
    <button class="btn filled st">${save}</button>
  </div></form>`;
  showDraft();
  editor.showModal();
}

function showDraft() {
  const fields = editor.querySelector('form').elements;
  const { item } = draft;
  if (fields.watched) fields.watched.value = item.watched;
  fields.rewatches.value = item.rewatches;
  for (const name of ['startedAt', 'finishedAt']) {
    if (fields[name].getAttribute('aria-invalid') !== 'true') fields[name].value = formatDate(item[name]);
  }
  for (const group of editor.querySelectorAll('[role=radiogroup]')) {
    const chips = [...group.children];
    const current = chips.find((c) => c.dataset.value === String(item[c.dataset.field]));
    for (const c of chips) {
      c.setAttribute('aria-checked', c === current);
      c.tabIndex = c === (current ?? chips[0]) ? 0 : -1;
    }
  }
  $('no-score').style.visibility = item.score ? '' : 'hidden';
}

function chooseChip(chip) {
  const { field, value } = chip.dataset;
  draft = field === 'status' ? setDraftStatus(draft, value) : editDraft(draft, field, Number(value));
  showDraft();
}

editor.addEventListener('keydown', (e) => {
  const chip = e.target.closest('[role=radio]');
  const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!chip || !by) return;
  e.preventDefault();
  const all = [...chip.parentElement.children];
  const next = all.at((all.indexOf(chip) + by) % all.length);
  next.focus();
  chooseChip(next);
});

editor.addEventListener('input', (e) => {
  const input = e.target;
  if (input.name === 'note') draft = editDraft(draft, 'note', input.value);
  if (input.name !== 'startedAt' && input.name !== 'finishedAt') return;
  if (e.inputType?.startsWith('insert') && input.selectionStart === input.value.length) input.value = maskDate(input.value);
  input.removeAttribute('aria-invalid');
});

editor.addEventListener('change', ({ target: input }) => {
  if (input.name === 'watched') draft = setDraftWatched(draft, input.value);
  else if (input.name === 'rewatches') draft = editDraft(draft, 'rewatches', Math.max(0, Math.floor(Number(input.value)) || 0));
  else if (input.name === 'startedAt' || input.name === 'finishedAt') {
    const date = parseDate(input.value);
    if (input.value.trim() && !date) input.setAttribute('aria-invalid', 'true');
    else draft = editDraft(draft, input.name, date);
  } else return;
  showDraft();
});

editor.addEventListener('submit', (e) => {
  e.preventDefault();
  const invalid = editor.querySelector('[aria-invalid=true]');
  if (invalid) { invalid.focus(); return; }
  const old = library.items.find((x) => x.id === draft.item.id);
  const item = applyEdit(library, opened, draft.item);
  if (!old && goBack && findAdded(library.items, item.tmdb).inside) {
    say('Это аниме уже есть в списке'); // Добавили в другой вкладке, пока форма была открыта.
    return;
  }
  if (!commit(putItem(library, item))) return;
  editor.close();
  focusItem(item.id);
  if (goBack) say(`Добавлено в «${labelOf(STATUSES, item.status)}»`, () => commit(removeItem(library, item.id)));
  else say('Изменения сохранены', old && undoTo(old, item));
});

// ---------- TMDB ----------

const adder = createAdder({
  getItems: () => library.items,
  say,
  onKey() { refreshFromTmdb(); cloud.run(); },
  openForm: (choice, back) => openEditor(normalizeItem({ ...choice, status: 'planned', checkedAt: Date.now() }), back),
});

const importer = createImporter({
  getLibrary: () => library,
  commit,
  say,
  backup: exportCopy,
  connectKey: (next) => adder.connect(next),
});

const cloud = createCloud({
  getLibrary: loadLibrary, // Свежий список: его могла изменить другая вкладка.
  isReadable: () => readable,
  commit: (next) => commitQuietly(next, true),
  say,
  backup: exportCopy,
  hasKey: () => Boolean(loadKey()),
  addKey: () => adder.about(),
  onKey: () => refreshFromTmdb(),
});

let refreshing = false;
async function refreshFromTmdb() {
  const key = loadKey();
  if (refreshing || !readable || !key || !library.items.some((x) => needsRefresh(x, Date.now()))) return;
  refreshing = true;
  try {
    const fresh = await refreshItems(createClient(key), library.items);
    let next = library;
    for (const x of fresh) {
      const now = next.items.find((o) => o.id === x.id);
      // За время запроса запись могли изменить или удалить: берём из ответа только данные базы.
      if (now) next = putItem(next, refreshed(now, x));
    }
    if (next === library) return;
    commitQuietly(next);
  } catch (e) {
    console.error('Не удалось обновить данные из TMDB', e);
  } finally {
    refreshing = false;
  }
}
const refreshed = (now, { title, originalTitle, year, poster, total, checkedAt }) =>
  normalizeItem({ ...now, title, originalTitle, year, poster, total: total >= now.watched ? total : now.total, checkedAt });

// ---------- Действия ----------

function setStatus(id) {
  status = id;
  savePref('status', id);
  endSearch();
  scrollTo(0, 0);
}

const actions = {
  add: () => (readable ? adder.start() : say('Список не прочитан, добавление отключено')),
  status: (b) => openPicker(b, 'Статус', STATUSES.map((s) => ({ ...s, icon: s.id, count: countOf(s.id) })), status, setStatus),
  sort: (b) => openPicker(b, 'Сортировка', SORTS, sort, (id) => { sort = id; savePref('sort', id); render(); }),
  more: (b) => openPicker(b, 'Список', [
    { id: 'cloud', label: 'Синхронизация', icon: 'cloud', count: cloud.label() },
    { id: 'export', label: 'Сохранить копию', icon: 'save' },
    { id: 'import', label: 'Загрузить копию', icon: 'load' },
    { id: 'shikimori', label: 'Импорт из Shikimori', icon: 'imp' },
    ...(library.left.length ? [{ id: 'left', label: 'Не импортировано', icon: 'rows', count: library.left.length }] : []),
    { id: 'tmdb', label: 'База TMDB', icon: 'key' },
  ], null, (id) => {
    if (id === 'tmdb') adder.about();
    else if (!readable) say('Список не прочитан, импорт, копии и синхронизация отключены');
    else if (id === 'cloud') cloud.open();
    else if (id === 'shikimori') importer.start();
    else if (id === 'left') importer.left();
    else if (id === 'export') exportCopy();
    else $('import-file').click();
  }),
  search() { root.classList.add('searching'); search.focus(); },
  endSearch() { endSearch(); $('open-search').focus(); },
  clear() { clearSearch(); search.focus(); },
  closeEditor: () => editor.close(),
  backToSearch() { editor.close(); goBack(); },
  clearScore() {
    draft = editDraft(draft, 'score', 0);
    showDraft();
    editor.querySelector('.scores .chip').focus();
  },
  remove() {
    const item = library.items.find((x) => x.id === draft.item.id);
    if (item && !commit(removeItem(library, item.id))) return;
    editor.close();
    focusItem(draft.item.id);
    if (item) say(`Удалено: ${item.title}`, undoTo(item));
  },
};

document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.action) actions[d.action](b);
  else if (d.status) setStatus(d.status);
  else if (d.view) { view = d.view; savePref('view', view); render(); }
  else if (d.open) openEditor(library.items.find((x) => x.id === d.open));
  else if (d.step) { draft = setDraftWatched(draft, draft.item.watched + Number(d.step)); showDraft(); }
  else if (d.field) chooseChip(b);
});

function exportCopy() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(library, null, 2)], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: `anime-library-${today()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('import-file').addEventListener('change', async (e) => {
  const [file] = e.target.files;
  if (!file) return;
  try {
    const incoming = normalizeLibrary(JSON.parse(await file.text()));
    if (commit(mergeLibraries(library, incoming))) say(`Копия загружена, всего записей: ${library.items.length}`);
  } catch (err) {
    say(`Не удалось загрузить копию: ${err instanceof SyntaxError ? 'файл повреждён' : err.message}`);
  }
  e.target.value = '';
});

let lastWidth = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === lastWidth) return;
  lastWidth = innerWidth;
  if (picker.open) picker.close();
  setSearching();
});
onOtherTabChange(reload);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshFromTmdb(); });
reload();
cloud.run();
refreshFromTmdb();
