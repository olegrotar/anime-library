// Экраны импорта из Shikimori. Сверка и план лежат в shikimori.js.
import { STATUSES, TYPES, formatDate, removeLeft, restoreLeft, today } from './library.js';
import {
  applyImport, createMatcher, differs, loadList, loadTable, matchAll, planImport, toMatch, undoImport, undoPlan,
} from './shikimori.js';
import { loadKey, loadPref, savePref } from './storage.js';
import { createClient } from './tmdb.js';
import { $, buttonOf, episodes, esc, icon, labelOf, messageOf } from './ui.js';

const dialog = $('importer');
const TITLE = 'Импорт из Shikimori';
const NICK = 'shikimori-nick';
const START_ERRORS = {
  nick: 'Такого пользователя нет. Проверьте ник.',
  closed: 'Список закрыт или пуст. Откройте его в настройках профиля на Shikimori.',
  offline: 'Нет связи с Shikimori. Попробуйте ещё раз.',
  server: 'Shikimori не отвечает. Попробуйте немного позже.',
};
const REASONS = {
  count: (x) => `В TMDB другое число серий: ${x.found}`,
  seasons: () => 'В TMDB это несколько сезонов',
  special: () => 'В TMDB это часть спецвыпусков сериала',
  date: () => 'В TMDB другая дата выхода',
  double: () => 'Совпадает с другой записью списка',
  missing: () => 'В TMDB не нашлось',
};

const topOf = (title, back) => `<div class="ed-top">
  ${back ? `<button class="icon-btn back-b st" type="button" data-do="${back}" aria-label="Назад">${icon('back')}</button>` : ''}
  <button class="icon-btn close st" type="button" data-do="close" aria-label="Закрыть">${icon('close')}</button>
  <h2 id="importer-title" tabindex="-1">${title}</h2></div>`;
const footOf = (...buttons) => `<div class="ed-foot im-foot"><div class="grow"></div>${buttons.join('')}</div>`;
const lineOf = (name, title, hint, count, action) => {
  const tag = action ? 'button' : 'div';
  return `<${tag} class="ln ${action ? 'st' : ''}" ${action ? `type="button" data-do="${action}"` : ''}>${icon(name)}<span><b>${title}</b><span class="text">${hint}</span></span>
    <span class="n num">${count}</span>${action ? icon('next') : ''}</${tag}>`;
};
const progressOf = (x) => `${labelOf(STATUSES, x.status)}${x.watched ? ` · ${x.watched} из ${x.total || '?'}` : ''}`;
const cardOf = (x, rest) => `<li class="lf"><span class="title">${esc(x.title)}</span>${rest}</li>`;
const metaOf = (s) => `<span class="meta">${esc(s)}</span>`;
const leftFacts = (x) => metaOf([labelOf(TYPES, x.type), x.year, x.total && episodes(x.total)].filter(Boolean).join(' · '))
  + metaOf(progressOf(x)) + `<p>${REASONS[x.reason](x)}</p>`;
const leftList = (list) => `<ul class="lfs">${list.map((x) => cardOf(x, leftFacts(x))).join('')}</ul>`;
const removableList = (list) => `<ul class="lfs">${list.map((x) => `<li class="lf rm"><div><span class="title">${esc(x.title)}</span>${leftFacts(x)}</div>
  <button class="icon-btn st" type="button" data-remove="${x.shikimoriId}" aria-label="Убрать: ${esc(x.title)}">${icon('del')}</button></li>`).join('')}</ul>`;
const dateOf = (at) => formatDate(today(new Date(at)));

// getLibrary: текущий список; commit: сохранить; backup: копия в файл; connectKey(next): экран ключа TMDB.
export function createImporter({ getLibrary, commit, say, backup, connectKey }) {
  let nick = '';
  let entries = [];
  let plan = null;
  let summary = null; // Итог последнего добавления.
  let table = null;
  let key = '';
  let match = null;
  const results = new Map(); // Живёт до закрытия вкладки: после обрыва сверка продолжается.
  const restore = new Set();
  let request = null;

  function open(html, tall = false) {
    dialog.className = `editor${tall ? ' tall' : ''}`;
    dialog.innerHTML = `<form novalidate>${html}</form>`;
    if (!dialog.open) dialog.showModal();
    $('importer-title').focus();
  }

  function startRequest() {
    request?.abort();
    request = new AbortController();
    return request.signal;
  }

  // ---------- Начало ----------

  function showStart(problem = '') {
    const { lastImport } = getLibrary();
    const last = lastImport ? `<div><div class="state">${icon('completed')}<div>Последний импорт: ${dateOf(lastImport.at)}
      <p class="text">Добавлено ${lastImport.ids.length}, отдельно ${lastImport.left.length}</p></div></div>
      <div class="acts">${buttonOf('text danger', 'askUndo', 'Отменить импорт')}</div></div>` : '';
    open(`${topOf(TITLE)}<div class="ed-body">${last}
      <p>Приложение прочитает ваш список и найдёт каждое аниме в TMDB. На Shikimori ничего не изменится.</p>
      <div><label class="field key"><span>Ник на Shikimori</span>
        <input id="nick" class="nick" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="nick-help" value="${esc(nick)}"></label>
        <p id="nick-help" class="help" aria-live="polite">Список должен быть открыт для всех. Пароль не нужен</p></div>
      <p class="text">Сначала вы увидите, что будет добавлено. До вашего согласия список не изменится.</p></div>
      ${footOf(buttonOf('text', 'close', 'Отмена'), '<button id="nick-go" class="btn filled st">Проверить список</button>')}`);
    if (problem) failNick(problem);
    else $('nick').focus();
  }

  function failNick(message) {
    const input = $('nick');
    input.setAttribute('aria-invalid', 'true');
    $('nick-help').textContent = message;
    input.focus();
  }

  async function readList() {
    const button = $('nick-go');
    if (button.disabled) return;
    nick = $('nick').value.trim();
    if (!nick) { failNick('Введите ник'); return; }
    if (!loadKey()) { showNoKey(); return; }
    const signal = startRequest();
    button.disabled = true;
    button.innerHTML = '<span class="spin"></span>Читаю список';
    try {
      const list = await loadList(nick, signal);
      if (signal.aborted) return;
      entries = list;
    } catch (e) {
      if (signal.aborted) return;
      button.disabled = false;
      button.textContent = 'Проверить список';
      if (!START_ERRORS[e.kind]) console.error(e);
      failNick(START_ERRORS[e.kind] ?? START_ERRORS.server);
      return;
    }
    savePref(NICK, nick);
    restore.clear();
    compare();
  }

  const showNoKey = (old = false) => open(`${topOf(TITLE)}<div class="ed-body">${messageOf('key', old ? 'Ключ больше не подходит' : 'Сначала нужен ключ TMDB',
    old ? 'TMDB не принимает сохранённый ключ. Введите новый, проверенное не потеряется.' : 'Без него нельзя найти аниме в базе. После ввода ключа вернётесь к импорту.',
    buttonOf('filled', 'key', 'Ввести ключ'))}</div>`);

  // ---------- Сверка ----------

  function showProgress(total, problem = '') {
    open(`${topOf(TITLE)}<div class="ed-body"><div class="prg"><p id="im-count" class="big num"></p><div class="bar"><i id="im-bar"></i></div>
      <p class="text" role="status">${problem || 'Сверяю даты и число серий с TMDB. Обычно это занимает минуту или две.'}</p></div>
      <p class="text">${problem ? 'Проверенное не потеряется, пока открыта эта вкладка.' : 'Не закрывайте вкладку.'} В список пока ничего не добавлено.</p></div>
      ${footOf(buttonOf('text', 'close', 'Прервать'), problem ? buttonOf('filled', 'compare', 'Продолжить') : '')}`);
    step(total);
  }

  function step(total, done = entries.filter((x) => results.has(x.shikimoriId)).length) {
    const all = toMatch(getLibrary(), entries).length || total;
    if (!$('im-count')) return;
    $('im-count').textContent = `${Math.min(done, all)} из ${all}`;
    $('im-bar').style.width = `${(Math.min(done, all) / all) * 100}%`;
  }

  async function compare() {
    const list = toMatch(getLibrary(), entries);
    if (!list.length) { showReady(); return; }
    const signal = startRequest();
    const count = () => list.filter((x) => results.has(x.shikimoriId)).length;
    showProgress(list.length);
    try {
      table ??= await loadTable(signal);
      if (key !== loadKey()) match = null;
      key = loadKey();
      match ??= createMatcher(createClient(key), table);
      await matchAll(list, match, results, () => { if (!signal.aborted) step(list.length, count()); }, signal);
      if (!signal.aborted) showReady();
    } catch (e) {
      if (signal.aborted) return;
      request.abort(); // Остальные запросы уже не нужны.
      if (e.kind === 'key') { showNoKey(true); return; }
      if (!e.kind) console.error(e);
      const where = table ? 'TMDB' : 'таблицей соответствий';
      showProgress(list.length, e.kind === 'offline' ? `Нет связи с ${where}. Проверьте интернет и продолжите с того же места.`
        : `${table ? 'TMDB не отвечает' : 'Таблица соответствий не отвечает'}. Подождите немного и продолжите с того же места.`);
    }
  }

  // ---------- План ----------

  const allLeft = () => [...plan.left, ...getLibrary().left.filter((x) => plan.leftBefore.some((e) => e.shikimoriId === x.shikimoriId))];
  const amount = () => plan.added.length + plan.deleted.filter((x) => restore.has(x.id)).length;

  function showReady() {
    const library = getLibrary();
    plan = planImport(library, entries, results);
    const left = plan.left.length + plan.leftBefore.length;
    if (!plan.added.length && !plan.deleted.length && !plan.left.length) {
      open(`${topOf(TITLE, 'start')}<div class="ed-body">${messageOf('completed', 'Новых аниме нет', 'Всё с Shikimori уже в вашем списке или лежит в отдельном.', buttonOf('tonal', 'close', 'Готово'))}</div>`, true);
      return;
    }
    const other = plan.have.filter(differs).length;
    const filled = library.items.length || library.left.length;
    open(`${topOf(TITLE, 'start')}<div class="ed-body"><p>На Shikimori ${entries.length} аниме. Проверка закончена.</p><div class="lns">
      ${lineOf('add', 'Добавятся', 'Точно совпали с TMDB', plan.added.length)}
      ${plan.have.length ? lineOf('check', 'Уже есть в списке', `Останутся как есть${other ? `, отличаются: ${other}` : ''}`, plan.have.length, 'have') : ''}
      ${left ? lineOf('rows', 'Не добавятся', plan.left.length ? 'Попадут в отдельный список, разберёте позже' : 'Уже лежат в отдельном списке', left, 'notAdded') : ''}</div>
      ${plan.deleted.length ? `<div><p class="sec">Вы удалили их из приложения</p><p class="text">Отметьте, если хотите вернуть.</p><div class="cks">${
        plan.deleted.map((x) => `<label class="ck st"><input type="checkbox" value="${esc(x.id)}" ${restore.has(x.id) ? 'checked' : ''}><span class="box">${icon('check')}</span>
          <span>${esc(x.title)}${metaOf(progressOf(x))}</span></label>`).join('')}</div></div>` : ''}
      <p class="text">${filled ? 'Перед добавлением копия текущего списка сохранится в «Загрузки». ' : ''}Весь импорт можно будет отменить.</p></div>
      ${footOf(buttonOf('text', 'close', 'Отмена'), '<button id="im-add" class="btn filled st" type="button" data-do="add"></button>')}`, true);
    showAmount();
  }

  function showAmount() {
    const n = amount();
    $('im-add').textContent = n || !plan.left.length ? `Добавить ${n}` : 'Сохранить отдельно';
    $('im-add').disabled = !n && !plan.left.length;
  }

  function showHave() {
    const other = plan.have.filter(differs);
    const same = plan.have.filter((x) => !differs(x));
    const block = (title, rows) => (rows.length ? `<div><p class="sec">${title}</p><ul class="lfs">${rows.join('')}</ul></div>` : '');
    open(`${topOf('Уже есть в списке', 'ready')}<div class="ed-body"><p class="text">Импорт не меняет эти записи. Если верны данные с Shikimori, исправьте запись сами.</p>
      ${block('Отличаются', other.map(({ entry, item }) => cardOf(item, `<dl><dt>В приложении</dt><dd>${progressOf(item)}</dd><dt>На Shikimori</dt><dd>${progressOf(entry)}</dd></dl>`)))}
      ${block('Совпадают', same.map(({ item }) => cardOf(item, metaOf(progressOf(item)))))}</div>`, true);
  }

  const showNotAdded = () => open(`${topOf('Не добавятся', 'ready')}<div class="ed-body">
    <p class="text">Данные с Shikimori сохранятся в отдельном списке: «Ещё» → «Не импортировано».</p>${leftList(allLeft())}</div>`, true);

  // ---------- Запись и итог ----------

  function add() {
    // Список могли изменить в другой вкладке, пока план был на экране.
    const library = getLibrary();
    plan = planImport(library, entries, results);
    const saved = Boolean(library.items.length || library.left.length);
    if (saved) backup();
    const next = applyImport(library, plan, restore);
    if (!commit(next)) {
      open(`${topOf(TITLE, 'ready')}<div class="ed-body">${messageOf('close', 'Не удалось сохранить', 'В браузере не хватило места. Список остался прежним, ничего не добавлено.', buttonOf('filled', 'ready', 'Повторить'))}</div>`, true);
      return;
    }
    const apart = new Set(next.left.map((x) => x.shikimoriId));
    const skipped = new Set([...plan.deleted.filter((x) => !restore.has(x.id)), ...plan.dismissed].map((x) => x.shikimoriId));
    summary = {
      saved, skipped: skipped.size, added: next.lastImport.ids.length,
      rows: STATUSES.map((s) => {
        const own = entries.filter((x) => x.status === s.id);
        const left = own.filter((x) => apart.has(x.shikimoriId)).length;
        return { label: s.label, all: own.length, left, inside: own.length - left - own.filter((x) => skipped.has(x.shikimoriId)).length };
      }).filter((x) => x.all),
    };
    showDone();
  }

  function showDone() {
    const { rows, saved, skipped, added } = summary;
    const sum = (field) => rows.reduce((n, x) => n + x[field], 0);
    const cells = (x) => [x.all, x.inside, x.left].map((n) => `<td class="num">${n}</td>`).join('');
    const { left } = getLibrary();
    open(`${topOf('Импорт завершён')}<div class="ed-body">
      <div class="state">${icon('completed')}<div>Добавлено ${added} аниме${saved ? '<p class="text">Копия прежнего списка сохранена в «Загрузки»</p>' : ''}</div></div>
      <div><table class="tb"><thead><tr><th scope="col">Статус</th><th scope="col">Shikimori</th><th scope="col">В списке</th><th scope="col">Отдельно</th></tr></thead>
        <tbody>${rows.map((x) => `<tr><th scope="row">${x.label}</th>${cells(x)}</tr>`).join('')}</tbody>
        <tfoot><tr><th scope="row">Всего</th>${cells({ all: sum('all'), inside: sum('inside'), left: sum('left') })}</tr></tfoot></table>
        ${skipped ? `<p class="text">Удалены вами раньше и не вернулись: ${skipped}</p>` : ''}</div>
      ${left.length ? `<div class="lns">${lineOf('rows', 'Не добавлено', 'Список останется в меню «Ещё»', left.length, 'left')}</div>` : ''}</div>
      ${footOf(buttonOf('text danger', 'undo', 'Отменить импорт'), buttonOf('filled', 'close', 'Готово'))}`, true);
  }

  // ---------- Отдельный список ----------

  let leftBack = '';
  function showLeft(back = leftBack) {
    leftBack = back;
    const { left } = getLibrary();
    open(left.length ? `${topOf('Не импортировано', back)}<div class="ed-body" id="im-left">
      <p class="text">У этих аниме нет точного совпадения в TMDB. Уберите те, с которыми уже разобрались: на основной список это не повлияет.</p>${removableList(left)}</div>
      ${footOf(buttonOf('text danger', 'removeAll', 'Убрать все'), buttonOf('filled', 'close', 'Готово'))}`
      : `${topOf('Не импортировано', back)}<div class="ed-body" id="im-left">${messageOf('completed', 'Всё разобрано', 'Этот пункт исчезнет из меню «Ещё».', buttonOf('tonal', 'close', 'Готово'))}</div>`, true);
  }

  // Перерисовывает список, не сдвигая прокрутку. Фокус остаётся рядом с нажатой кнопкой.
  function redrawLeft(index = -1) {
    if (!dialog.open || !$('im-left')) return;
    const at = $('im-left').scrollTop;
    showLeft();
    $('im-left').scrollTop = at;
    const buttons = dialog.querySelectorAll('[data-remove]');
    if (index >= 0) buttons[Math.min(index, buttons.length - 1)]?.focus({ preventScroll: true });
  }

  function removeFromLeft(ids) {
    const library = getLibrary();
    const gone = library.left.filter((x) => ids.includes(x.shikimoriId));
    const index = library.left.indexOf(gone[0]);
    if (gone.length && !commit(removeLeft(library, ids))) return;
    redrawLeft(index);
    if (!gone.length) return; // Уже убрали на другом устройстве.
    say(gone.length > 1 ? `Список очищен, убрано аниме: ${gone.length}` : `Убрано: «${gone[0].title}»`, () => {
      if (commit(restoreLeft(getLibrary(), library.left, ids))) redrawLeft(index);
    });
  }

  // ---------- Отмена ----------

  function askUndo() {
    const { at, removed, kept, left } = undoPlan(getLibrary());
    open(`${topOf('Отменить импорт?', 'start')}<div class="ed-body">
      <p>Из списка уйдут аниме, добавленные ${dateOf(at)}: ${removed.length}.${left ? ` Из отдельного списка: ${left}.` : ''}</p>
      ${kept ? `<p class="text">Останутся записи, которые вы меняли после импорта: ${kept}.</p>` : ''}</div>
      ${footOf(buttonOf('text', 'start', 'Оставить'), buttonOf('filled bad', 'undo', 'Отменить импорт'))}`);
  }

  function undo() {
    const library = getLibrary();
    const { removed } = undoPlan(library);
    if (!commit(undoImport(library))) return;
    dialog.close();
    say(`Импорт отменён, удалено аниме: ${removed.length}`);
  }

  // ---------- Действия ----------

  const actions = {
    close: () => dialog.close(),
    start: () => showStart(),
    key() { dialog.close(); connectKey(() => (entries.length ? compare() : showStart())); },
    compare, ready: showReady, have: showHave, notAdded: showNotAdded, add, done: showDone, left: () => showLeft('done'), askUndo, undo,
    removeAll: () => removeFromLeft(getLibrary().left.map((x) => x.shikimoriId)),
  };
  dialog.addEventListener('click', (e) => {
    const { do: action, remove } = e.target.closest('button')?.dataset ?? {};
    if (remove) removeFromLeft([Number(remove)]);
    else if (action) actions[action]();
  });
  dialog.addEventListener('change', (e) => {
    if (e.target.type !== 'checkbox') return;
    if (e.target.checked) restore.add(e.target.value); else restore.delete(e.target.value);
    showAmount();
  });
  dialog.addEventListener('input', (e) => {
    if (e.target.id !== 'nick') return;
    e.target.removeAttribute('aria-invalid');
    $('nick-help').textContent = 'Список должен быть открыт для всех. Пароль не нужен';
  });
  dialog.addEventListener('submit', (e) => {
    e.preventDefault();
    if ($('nick')) readList();
  });
  dialog.addEventListener('close', () => { if (!dialog.open) request?.abort(); });

  return {
    start() {
      nick ||= loadPref(NICK, '');
      showStart();
    },
    left: () => showLeft(''),
  };
}
