// Экраны синхронизации и её расписание. Сам обмен лежит в sync.js.
import { GOOGLE_API } from './config.js';
import { formatDate, today } from './library.js';
import { createDrive } from './drive.js';
import { currentToken, forgetToken, login, prepare } from './google.js';
import { loadJson, loadKeyRecord, saveJson, saveKeyRecord } from './storage.js';
import { createSync } from './sync.js';
import { $, buttonOf, esc, icon, messageOf } from './ui.js';

const dialog = $('cloud');
const strip = $('note');
const TITLE = 'Синхронизация';
const MEMORY = 'sync';
const PAUSE = 3000;
const MINUTE = 60_000;
const SAFE = 'Правки сохранены на устройстве';

const LOGIN_ERRORS = {
  popup: 'Окно Google закрылось до входа. Попробуйте ещё раз.',
  blocked: 'Браузер не дал открыть окно Google. Разрешите всплывающие окна для этой страницы.',
  denied: 'Google не дал доступ к файлу. Попробуйте ещё раз и отметьте разрешение в окне Google.',
  setup: 'Синхронизация не настроена: в приложении нет ID клиента Google.',
  api: 'В проекте Google Cloud не включён Google Drive API.',
  net: 'Нет связи с Google. Проверьте интернет и попробуйте ещё раз.',
  offline: 'Нет связи с Google. Проверьте интернет и попробуйте ещё раз.',
  full: 'На Google Диске нет места.',
  local: 'На устройстве не хватило места. Список не изменился.',
  server: 'Google Диск не отвечает. Попробуйте немного позже.',
};
const loginError = (e) => {
  if (!LOGIN_ERRORS[e.kind]) console.error(e);
  return LOGIN_ERRORS[e.kind] ?? LOGIN_ERRORS.server;
};
// Ошибки, которые сами не пройдут: повторяем их только по нажатию или при возвращении в приложение.
const STUCK = ['broken', 'newer', 'missing', 'account', 'full', 'local'];
const LABELS = { off: 'Выключена', wait: 'Нет сети', login: 'Нужен вход', account: 'Нужен вход', server: 'Ошибка', api: 'Ошибка', ...Object.fromEntries(STUCK.filter((x) => x !== 'account').map((x) => [x, 'Остановлена'])) };
const COPY = { day: 'За день', many: 'Перед удалением многих аниме', merge: 'Перед объединением', restore: 'Перед восстановлением' };

const timeOf = (at) => new Date(at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
const dayOf = (at) => today(new Date(at));
const isToday = (at) => dayOf(at) === today();
const momentOf = (at, joiner = ', ') => (at ? `${isToday(at) ? 'Сегодня' : formatDate(dayOf(at))}${joiner}${timeOf(at)}` : 'ещё не было');

const topOf = (title, back) => `<div class="ed-top">
  ${back ? `<button class="icon-btn back-b st" type="button" data-do="${back}" aria-label="Назад">${icon('back')}</button>` : ''}
  <button class="icon-btn close st" type="button" data-do="close" aria-label="Закрыть">${icon('close')}</button>
  <h2 id="cloud-title" tabindex="-1">${title}</h2></div>`;
const footOf = (...buttons) => `<div class="ed-foot im-foot"><div class="grow"></div>${buttons.join('')}</div>`;
const factOf = (name, title, hint) => `<div class="ln">${icon(name)}<span><b>${title}</b><span class="text">${hint}</span></span></div>`;
const stateOf = (name, title, hint, bad) => `<div class="state ${bad ? 'bad' : ''}">${name === 'spin' ? '<span class="spin"></span>' : icon(name)}<div>${title}${hint ? `<p class="text">${hint}</p>` : ''}</div></div>`;
const rowOf = (title, n) => `<tr><th scope="row">${title}</th><td class="num">${n}</td></tr>`;

// getLibrary: свежий список; commit: записать результат синхронизации; backup: копия в «Загрузки»; addKey: экран ключа TMDB;
// onKey: с Диска пришёл другой ключ.
export function createCloud({ getLibrary, isReadable, commit, say, backup, hasKey, addKey, onKey }) {
  let view = '';
  let choice = null;
  let picked = null; // Копия, которую собираются восстановить.
  let copies = [];
  let timer;
  let paint;
  let asked = false; // Вошли по кнопке в полосе: по окончании скажем об этом.

  const sync = createSync({
    getLibrary, commit,
    load: () => loadJson(MEMORY), save: (x) => saveJson(MEMORY, x),
    auth: { token: currentToken, forget: forgetToken },
    keys: { load: loadKeyRecord, save(record) { saveKeyRecord(record); onKey(); } },
    connect: (token) => createDrive(token, GOOGLE_API),
    lock: (work) => (navigator.locks ? navigator.locks.request('anime-library-sync', work) : work()),
    onState({ kind }) {
      clearTimeout(paint);
      if (kind === 'sync' && !asked) paint = setTimeout(show, 400); // Обычная проверка успевает раньше, экран не мигает.
      else show();
      if (kind === 'login' || kind === 'account') prepare().catch(() => {}); // Окно входа должно открыться сразу по нажатию.
    },
  });

  // ---------- Полоса над списком ----------

  function drawStrip() {
    const { kind, pending } = sync.state();
    const wait = pending ? `Правок ждут отправки: ${pending}` : 'Чтобы синхронизировать список';
    const line = {
      login: ['cloudoff', 'Войдите в Google', wait, buttonOf('filled', 'login', 'Войти')],
      account: ['cloudoff', 'Это другой аккаунт Google', `Список хранится в ${esc(sync.state().account ?? '')}`, buttonOf('filled', 'login', 'Войти')],
      sync: asked && ['spin', 'Синхронизирую'],
      ...Object.fromEntries(Object.entries({ broken: 'Файл на Диске повреждён', newer: 'Нужно обновить приложение', missing: 'Файла на Диске нет', full: 'На Google Диске нет места', local: 'На устройстве нет места' })
        .map(([k, text]) => [k, ['warn', 'Синхронизация остановлена', text, buttonOf('text', 'status', 'Подробнее'), true]])),
    }[kind];
    strip.innerHTML = line ? `<div class="note ${line[4] ? 'bad' : ''}">${line[0] === 'spin' ? '<span class="spin"></span>' : icon(line[0])}
      <div><b>${line[1]}</b>${line[2] ? `<span class="text">${line[2]}</span>` : ''}</div>${line[3] ?? ''}</div>` : '';
  }

  function show() {
    drawStrip();
    if (dialog.open && view === 'status') showStatus();
  }

  // ---------- Окно ----------

  function open(name, html, tall = false) {
    const before = view === name ? document.activeElement?.dataset?.do : '';
    view = name;
    dialog.className = `editor${tall ? ' tall' : ''}`;
    dialog.innerHTML = `<form novalidate>${html}</form>`;
    if (!dialog.open) dialog.showModal();
    ((before && dialog.querySelector(`[data-do="${before}"]:not([disabled])`)) || $('cloud-title')).focus();
  }

  function showStart(problem = '', busy = false) {
    prepare().catch(() => {});
    open('start', `${topOf(TITLE)}<div class="ed-body">${problem ? `<div role="alert">${stateOf('warn', problem, '', true)}</div>` : ''}
      <p>Один список на всех ваших устройствах. Он хранится файлом в вашем Google Диске.</p>
      <div class="lns">${factOf('lock', 'Только свои файлы', 'Остальной Диск приложение не видит')}
        ${factOf('cloud', 'Правки объединяются', 'Можно менять список на разных устройствах и без интернета')}
        ${factOf('key', 'Иногда нужен вход', 'Доступ действует около часа, потом понадобится одно нажатие')}</div>
      <p class="text">Ключ TMDB тоже сохранится на вашем Диске. На новом устройстве вводить его не придётся.</p></div>
      ${footOf(buttonOf('text', 'close', 'Отмена'), `<button class="btn filled st" type="button" data-do="connect" ${busy ? 'disabled' : ''}>${busy ? '<span class="spin"></span>Жду вход' : 'Подключить'}</button>`)}`);
  }

  async function connect() {
    if (!isReadable()) { showStart('Список на устройстве не прочитан, синхронизация отключена.'); return; }
    showStart('', true);
    try {
      if (!currentToken()) await login();
      finish(await sync.connect());
    } catch (e) {
      if (e.kind === 'login') forgetToken();
      if (view === 'start') showStart(loginError(e));
    }
  }

  function finish(result) {
    if (!dialog.open && result.kind !== 'choice') { say('Устройство подключено'); return; }
    if (result.kind === 'choice') { choice = result; showChoice(); return; }
    const { total } = result;
    const texts = {
      sent: [`Список сохранён на Диске, аниме: ${total}`, 'На другом устройстве откройте приложение и подключите тот же аккаунт'],
      got: [`Список получен с Диска, аниме: ${total}`, hasKey() ? '' : 'Чтобы добавлять аниме, введите на этом устройстве ключ TMDB'],
      joined: [`Списки объединены, всего аниме: ${total}`, choice ? 'Копия прежнего списка сохранена в «Загрузки»' : ''],
    }[result.kind];
    choice = null;
    if (!texts) { showStatus(); return; }
    open('done', `${topOf('Устройство подключено')}<div class="ed-body">${stateOf('cloud', ...texts)}</div>
      ${footOf(result.kind === 'got' && !hasKey() ? buttonOf('text', 'key', 'Ввести ключ') : '', buttonOf('filled', 'close', 'Готово'))}`);
  }

  const radioOf = (value, title, hint) => `<label class="ck st"><input type="radio" name="how" value="${value}" ${value === 'merge' ? 'checked' : ''}><span class="box dot"></span><span>${title}<span class="meta">${hint}</span></span></label>`;
  const showChoice = () => open('choice', `${topOf('Списки уже есть')}<div class="ed-body"><p>И на устройстве, и на Диске есть аниме. Что сделать?</p>
    <table class="tb"><tbody>${rowOf('На этом устройстве', choice.mine)}${rowOf('На Google Диске', choice.remote)}${rowOf('Есть в обоих', choice.both)}</tbody></table>
    <div class="cks" role="radiogroup" aria-label="Что сделать">
      ${radioOf('merge', 'Объединить', `Всего аниме станет: ${choice.merged}. Если запись есть в обоих, останется более новая правка`)}
      ${radioOf('take', 'Взять список с Диска', choice.onlyMine ? `С устройства уйдут аниме, которых нет на Диске: ${choice.onlyMine}` : 'Всё, что есть на устройстве, есть и на Диске')}</div>
    <p class="text">Копия списка с этого устройства сначала сохранится в «Загрузки».</p></div>
    ${footOf(buttonOf('text', 'close', 'Отмена'), '<button id="how" class="btn filled st" type="button" data-do="choose">Объединить</button>')}`);

  async function choose() {
    const how = dialog.querySelector('[name=how]:checked').value;
    $('how').disabled = true;
    $('how').innerHTML = '<span class="spin"></span>Объединяю';
    backup();
    try {
      finish(await choice[how]());
    } catch (e) {
      choice = null;
      showStart(loginError(e));
    }
  }

  function showStatus() {
    const { kind, at, pending, account } = sync.state();
    if (kind === 'off') { showStart(); return; }
    const total = getLibrary().items.length;
    const safe = pending ? `Правок ждут отправки: ${pending}. Они сохранены на устройстве` : 'Список на устройстве работает как обычно';
    const retry = buttonOf('tonal', 'sync', 'Повторить');
    const again = buttonOf('text', 'sync', 'Повторить');
    const [mark, title, hint, buttons, bad] = {
      ok: ['cloud', 'Всё синхронизировано', `${momentOf(at, ' в ')} · аниме: ${total}`, buttonOf('tonal', 'sync', 'Синхронизировать')],
      sync: ['spin', 'Синхронизирую', `Последний раз: ${momentOf(at, ' в ')}`, '<button class="btn tonal st" type="button" disabled>Синхронизировать</button>'],
      wait: ['cloudoff', 'Нет связи с Google', safe, retry],
      login: ['cloudoff', 'Нужен вход в Google', safe, buttonOf('filled', 'login', 'Войти')],
      account: ['warn', 'Это другой аккаунт Google', `Войдите в ${esc(account ?? '')}. ${SAFE}`, buttonOf('filled', 'login', 'Войти'), true],
      full: ['warn', 'На Google Диске нет места', `Освободите место и повторите. ${SAFE}`, retry, true],
      local: ['warn', 'На устройстве нет места', 'Браузер не смог записать объединённый список. Прежний список цел, на Диске ничего не изменилось', retry, true],
      missing: ['warn', 'Файла на Диске нет', `Возможно, его удалили. На этом устройстве список цел, аниме: ${total}. Файл можно вернуть из корзины Диска или создать заново`, buttonOf('filled', 'recreate', 'Создать заново') + again, true],
      broken: ['warn', 'Файл на Диске повреждён', `Приложение его не изменило. На этом устройстве список цел, аниме: ${total}`, buttonOf('filled', 'copies', 'Выбрать копию') + buttonOf('text', 'rewrite', 'Записать с устройства') + again, true],
      newer: ['warn', 'Нужно обновить приложение', `Файл на Диске создан более новой версией. Обновите страницу. ${SAFE}`, buttonOf('filled', 'reload', 'Обновить страницу'), true],
      api: ['warn', 'Google Drive API не включён', 'Включите его в проекте Google Cloud и повторите', retry, true],
    }[kind] ?? ['warn', 'Google Диск не отвечает', `Приложение повторит попытку само. ${SAFE}`, retry, true];
    open('status', `${topOf(TITLE)}<div class="ed-body"><div><div role="status">${stateOf(mark, title, hint, bad)}</div><div class="acts">${buttons}</div></div>
      <div class="lns"><button class="ln st" type="button" data-do="copies">${icon('history')}<span><b>Копии</b><span class="text">Обычно одна в день, хранятся последние 14</span></span><span></span>${icon('next')}</button></div>
      <div class="about">${account ? `<p class="text">Аккаунт: ${esc(account)}</p>` : ''}<p class="text">Файл anime-library.json в папке «Аниметека» на Google Диске</p>
        <div class="acts out">${buttonOf('text danger', 'askOff', 'Отключить устройство')}</div></div></div>`);
  }

  // Вход по нажатию, затем синхронизация. Повторный вход обычно проходит без вопросов.
  async function signIn() {
    const button = document.activeElement?.closest?.('[data-do=login]');
    if (button) button.disabled = true;
    asked = view !== 'status' || !dialog.open;
    try {
      await login(sync.state().account);
      const ok = await sync.sync(true);
      if (ok && asked) say('Синхронизировано');
    } catch (e) {
      say(loginError(e));
    } finally {
      asked = false;
      show();
    }
  }

  // ---------- Копии ----------

  const waiting = (title, back, text) => `${topOf(title, back)}<div class="ed-body"><div role="status">${stateOf('spin', text)}</div></div>`;
  const failed = (title, back, e, action) => {
    const needLogin = e.kind === 'login';
    if (needLogin) sync.sync(); // Покажет, что нужен вход.
    return `${topOf(title, back)}<div class="ed-body">${messageOf(needLogin ? 'cloudoff' : 'warn', needLogin ? 'Нужен вход в Google' : e.kind === 'broken' ? 'Копия повреждена' : 'Не получилось',
      needLogin ? 'Вернитесь назад и войдите.' : e.kind === 'broken' ? 'Выберите другую копию. Список не изменился.' : loginError(e), needLogin || e.kind === 'broken' ? '' : buttonOf('filled', action, 'Повторить'))}</div>`;
  };

  async function showCopies() {
    open('copies', waiting('Копии', 'status', 'Читаю список копий'), true);
    let html;
    try {
      copies = await sync.copies();
      html = copies.length ? `${topOf('Копии', 'status')}<div class="ed-body"><p class="text">Копии лежат в папке «Аниметека» на Google Диске. Справа число аниме.</p>
        <div class="lns">${copies.map((x, i) => `<button class="ln st" type="button" data-do="pick" data-n="${i}">${icon('history')}<span><b>${momentOf(x.createdAt)}</b><span class="text">${COPY[x.reason] ?? ''}</span></span><span class="n num">${x.count || ''}</span>${icon('next')}</button>`).join('')}</div></div>`
        : `${topOf('Копии', 'status')}<div class="ed-body">${messageOf('history', 'Копий пока нет', 'Первая появится перед следующим изменением файла на Диске.')}</div>`;
    } catch (e) { html = failed('Копии', 'status', e, 'copies'); }
    if (dialog.open && view === 'copies') open('copies', html, true);
  }

  async function pick(button) {
    const file = copies[button.dataset.n];
    open('restore', waiting('Восстановить копию?', 'copies', 'Читаю копию'));
    let html;
    try {
      picked = await sync.readCopy(file.id);
      html = `${topOf('Восстановить копию?', 'copies')}<div class="ed-body"><p>Список станет таким, каким был ${momentOf(file.createdAt, ' в ').replace('Сегодня', 'сегодня')}, на всех подключённых устройствах.</p>
        <table class="tb"><tbody>${rowOf('Вернутся', picked.back)}${rowOf('Изменятся', picked.changed)}${rowOf('Уйдут из списка', picked.gone)}</tbody>
          <tfoot>${rowOf('Всего станет', picked.total)}</tfoot></table>
        <p class="text">Текущий список сначала сохранится отдельной копией, поэтому к нему можно вернуться.</p></div>
        ${footOf(buttonOf('text', 'copies', 'Отмена'), buttonOf('filled', 'restore', 'Восстановить'))}`;
    } catch (e) { html = failed('Восстановить копию?', 'copies', e, 'copies'); }
    if (dialog.open && view === 'restore') open('restore', html);
  }

  async function restore(button) {
    button.disabled = true;
    button.innerHTML = '<span class="spin"></span>Восстанавливаю';
    if (!await sync.restore(picked.copy)) { if (dialog.open) showStatus(); return; }
    dialog.close();
    say(`Копия восстановлена, всего аниме: ${getLibrary().items.length}`);
  }

  const askOff = () => {
    const { pending } = sync.state();
    open('off', `${topOf('Отключить устройство?', 'status')}<div class="ed-body"><p>Список останется и на устройстве, и на Google Диске, но изменения больше не будут передаваться.</p>
      ${pending ? `<p>Правок ещё не отправлено: ${pending}. На Диск они не попадут, пока вы не подключите устройство снова.</p>` : ''}
      <p class="text">Подключить устройство снова можно в любой момент.</p></div>
      ${footOf(buttonOf('text', 'status', 'Отмена'), buttonOf('filled bad', 'off', 'Отключить'))}`);
  };

  // ---------- Действия и расписание ----------

  const actions = {
    close: () => dialog.close(),
    connect, choose, restore, pick, askOff,
    status: () => showStatus(),
    copies: showCopies,
    login: signIn,
    sync: () => sync.sync(),
    recreate: () => sync.recreate(),
    rewrite: () => sync.rewrite(),
    reload: () => location.reload(),
    key() { dialog.close(); addKey(); },
    off() { sync.disconnect(); dialog.close(); say('Устройство отключено, список остался'); },
  };
  const onClick = (e) => {
    const button = e.target.closest('[data-do]');
    if (button) actions[button.dataset.do](button);
  };
  dialog.addEventListener('click', onClick);
  strip.addEventListener('click', onClick);
  dialog.addEventListener('submit', (e) => e.preventDefault());
  dialog.addEventListener('change', (e) => {
    if (e.target.name === 'how') $('how').textContent = e.target.value === 'merge' ? 'Объединить' : 'Взять с Диска';
  });

  const run = () => { if (isReadable()) sync.sync(); };
  const visible = () => !document.hidden && isReadable();
  document.addEventListener('visibilitychange', () => { if (visible()) run(); });
  addEventListener('online', run);
  setInterval(() => { if (visible() && !STUCK.includes(sync.state().kind)) run(); }, MINUTE);

  return {
    open: () => (sync.state().kind === 'off' ? showStart() : showStatus()),
    label() {
      const { kind, at } = sync.state();
      return LABELS[kind] ?? (at ? (isToday(at) ? timeOf(at) : formatDate(dayOf(at)).slice(0, 5)) : '');
    },
    changed(ids) {
      sync.changed(ids);
      clearTimeout(timer);
      if (sync.state().kind !== 'off') timer = setTimeout(() => { if (!STUCK.includes(sync.state().kind)) run(); else drawStrip(); }, PAUSE);
    },
    run,
  };
}
