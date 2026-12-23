// Добавление из TMDB: ключ, поиск, выбор сезона. Форма записи остаётся в app.js.
import { STATUSES, TYPES } from './library.js';
import { isSynced, loadKey, removeKey, saveKey } from './storage.js';
import { checkKey, createClient, entriesOf, findAdded, loadShow, movieChoice, searchTitles } from './tmdb.js';
import { $, buttonOf, episodes, esc, headOf, icon, labelOf, messageOf, posterOf, seasons } from './ui.js';

const MANY_SEASONS = 6; // С такого числа предлагаем и весь сериал одной записью.
const dialog = $('adder');

const SKELETON = `<div class="res" role="status" aria-label="Загрузка">${'<div class="sk"><i></i><div><i></i><i></i></div></div>'.repeat(5)}</div>`;
const SOURCE = '<p class="src">Данные: <img src="img/tmdb.svg" alt="TMDB"></p>';
const HINT = '<p class="hint">Введите название на русском, английском или японском</p>';

// Как и в списке, кнопки «Закрыть» и «Назад» стоят в шапке; на телефоне остаётся одна из них.
const topOf = (title, back) => `<div class="ed-top">
  ${back ? `<button class="icon-btn back-b st" type="button" data-do="back" aria-label="Назад">${icon('back')}</button>` : ''}
  <button class="icon-btn close st" type="button" data-do="close" aria-label="Закрыть">${icon('close')}</button>
  <h2 id="adder-title" tabindex="-1">${title}</h2></div>`;

function errorOf(error, retry) {
  if (error.kind === 'key') {
    return messageOf('key', 'Ключ больше не подходит', 'TMDB не принимает сохранённый ключ. Введите новый, список останется на месте.', buttonOf('filled', 'key', 'Ввести ключ'));
  }
  if (error.kind === 'offline') {
    return messageOf('cloudoff', 'Нет связи с TMDB', 'Проверьте интернет. Если другие сайты открываются, TMDB может быть недоступен в вашей сети.', buttonOf('filled', retry, 'Повторить'));
  }
  return messageOf('cloudoff', 'TMDB не отвечает', 'База временно не работает. Попробуйте ещё раз немного позже.', buttonOf('filled', retry, 'Повторить'));
}

// getItems: записи списка; openForm(choice, back): форма добавления; say: сообщение внизу; onKey: ключ сохранён или удалён.
export function createAdder({ getItems, openForm, say, onKey }) {
  let query = '';
  let found = null; // { anime, other }
  let showOther = false;
  let picked = null; // Сериал из результатов, у которого выбирают сезон.
  let show = null;
  let choices = [];
  let request = null; // Новый запрос отменяет прежний, поздний ответ не затрёт свежий.
  let timer;
  let afterKey = null; // Куда вернуться, если ключ понадобился не для поиска.

  const client = () => createClient(loadKey());

  function open(html, { tall = true } = {}) {
    dialog.className = `editor${tall ? ' tall' : ''}`;
    dialog.innerHTML = html;
    if (!dialog.open) dialog.showModal();
  }

  function startRequest() {
    request?.abort();
    request = new AbortController();
    return request.signal;
  }

  function stop() {
    clearTimeout(timer);
    request?.abort();
  }

  // ---------- Ключ ----------

  function openKey() {
    stop();
    const go = (kind) => `<button class="btn filled st ${kind}">Проверить и сохранить</button>`;
    open(`<form novalidate>${topOf('Подключить TMDB')}
      <div class="ed-body">
        <p>Аниме ищется в базе TMDB. Для этого нужен ваш личный ключ, он бесплатный.</p>
        <ol class="steps">
          <li><span>Войдите на <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener noreferrer">themoviedb.org</a> или создайте аккаунт</span></li>
          <li><span>В настройках откройте раздел API и запросите ключ</span></li>
          <li><span>Скопируйте ключ и вставьте сюда</span></li>
        </ol>
        <div><label class="field key"><span>Ключ TMDB</span>
          <input id="tmdb-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="key-help"></label>
          <p id="key-help" class="help" aria-live="polite">Подойдёт и ключ API, и токен доступа для чтения</p></div>
        <p class="text">Ключ не попадает в копию списка. Если подключена синхронизация, он сохранится на вашем Google Диске для других устройств.</p>
        ${go('key-go')}
      </div>
      <div class="ed-foot"><div class="grow"></div>${buttonOf('text', 'close', 'Отмена')}${go('')}</div></form>`, { tall: false });
    // Кнопка «глаз» стоит вне label, иначе её нажатие уходит в поле.
    $('tmdb-key').parentElement.insertAdjacentHTML('afterend', `<button class="icon-btn eye st" type="button" data-do="eye" aria-label="Показать ключ" aria-pressed="false">${icon('eye')}</button>`);
    $('tmdb-key').focus();
  }

  async function submitKey() {
    const input = $('tmdb-key');
    const key = input.value.trim();
    const help = $('key-help');
    const buttons = [...dialog.querySelectorAll('.btn.filled')];
    const fail = (message) => {
      input.setAttribute('aria-invalid', 'true');
      help.textContent = message;
      input.focus();
    };
    if (buttons[0].disabled) return;
    if (!key) { fail('Вставьте ключ'); return; }
    const signal = startRequest();
    for (const b of buttons) { b.disabled = true; b.innerHTML = '<span class="spin"></span>Проверяю'; }
    try {
      await checkKey({ get: (path) => createClient(key).get(path, {}, signal) });
      if (signal.aborted) return;
      saveKey(key);
    } catch (e) {
      if (signal.aborted) return;
      for (const b of buttons) { b.disabled = false; b.textContent = 'Проверить и сохранить'; }
      if (e.kind === 'key') fail('TMDB не принял ключ. Проверьте, что он скопирован целиком.');
      else if (e.kind === 'offline') fail('Нет связи с TMDB, ключ не проверен. Попробуйте ещё раз.');
      else if (e.kind) fail('TMDB не отвечает, ключ не проверен. Попробуйте позже.');
      else fail('Не удалось сохранить ключ в этом браузере.');
      return;
    }
    if (afterKey) {
      const next = afterKey;
      dialog.close();
      next();
    } else openSearch();
    say('Ключ подключён');
    onKey();
  }

  function openAbout() {
    stop();
    const has = Boolean(loadKey());
    open(`<form novalidate>${topOf('База TMDB')}<div class="ed-body">
      <div><div class="state">${icon(has ? 'check' : 'key')}<div>${has ? 'Ключ подключён' : 'Ключ не подключён'}<p class="text">${
        has ? (isSynced() ? 'Хранится в этом браузере и на вашем Google Диске' : 'Хранится только в этом браузере') : 'Без него нельзя искать и добавлять аниме'}</p></div></div>
      <div class="acts">${buttonOf('tonal', 'key', has ? 'Заменить ключ' : 'Подключить')}${has ? buttonOf('text danger', 'removeKey', 'Удалить ключ') : ''}</div></div>
      <div class="about"><img class="logo" src="img/tmdb.svg" alt="TMDB">
        <p class="text">Названия, постеры и число серий взяты из базы <a href="https://www.themoviedb.org/" target="_blank" rel="noopener noreferrer">TMDB</a>. Приложение использует TMDB, но не одобрено и не сертифицировано TMDB.</p>
        <p class="text" lang="en">This product uses the TMDB API but is not endorsed or certified by TMDB.</p></div>
    </div></form>`, { tall: false });
    $('adder-title').focus();
  }

  // ---------- Поиск ----------

  function openSearch() {
    show = null;
    open(`<form novalidate>${topOf('Добавить аниме')}<div class="ed-body">
      <div class="search" role="search"><span class="lead">${icon('search')}</span>
        <input id="tmdb-q" type="search" placeholder="Название аниме" aria-label="Название аниме" autocomplete="off" enterkeyhint="search" value="${esc(query)}">
        <button id="tmdb-clear" class="icon-btn st" type="button" data-do="clear" aria-label="Очистить">${icon('close')}</button></div>
      <div id="found"></div></div></form>`);
    $('tmdb-clear').hidden = !query;
    if (found) showFound();
    else if (query) runSearch();
    else $('found').innerHTML = HINT;
    $('tmdb-q').focus();
  }

  function addedLabel(x) {
    const own = entriesOf(getItems(), x.kind, x.id);
    if (!own.length) return '';
    const whole = own.find((o) => o.tmdb.season === null);
    if (whole) return `В списке: ${labelOf(STATUSES, whole.status)}`;
    const numbers = [...new Set(own.map((o) => o.tmdb.season))].filter(Boolean).sort((a, b) => a - b);
    const label = (n) => (own.some((o) => o.tmdb.season === n && o.tmdb.from === null) ? n : `${n} (частично)`);
    const names = [numbers.length && `${numbers.length > 1 ? 'сезоны' : 'сезон'} ${numbers.map(label).join(', ')}`,
      own.some((o) => o.tmdb.season === 0) && 'спецвыпуски'];
    return `В списке: ${names.filter(Boolean).join(', ')}`;
  }

  // off: уже в списке, нажать нельзя. next: дальше будет выбор сезона.
  function rowOf({ title, lines, poster, letter = title, added, off, next }, attribute) {
    const tag = off ? 'div' : 'button';
    return `<${tag} class="row ${off ? '' : 'st'}" ${off ? '' : `type="button" ${attribute}`}>${posterOf({ title: letter, poster })}
      <span><span class="title">${esc(title)}</span>${lines.filter(Boolean).map((l) => `<span class="meta">${esc(l)}</span>`).join('')}
      ${added ? `<span class="in">${icon('check')}${esc(added)}</span>` : ''}</span>${off ? '' : icon(next ? 'next' : 'add')}</${tag}>`;
  }

  const foundRow = (list) => (x, i) => {
    const added = addedLabel(x);
    const kind = labelOf(TYPES, x.kind);
    return rowOf({ ...x, lines: [x.originalTitle, [kind, x.year].filter(Boolean).join(' · ')], added, off: added && x.kind === 'movie', next: x.kind === 'tv' },
      `data-list="${list}" data-i="${i}"`);
  };

  function showFound() {
    const { anime, other } = found;
    const more = (kind) => buttonOf(kind, 'other', `Показать не аниме: ${other.length}`);
    let html;
    if (!anime.length && !other.length) {
      html = messageOf('search', 'Ничего не нашлось', 'Проверьте название или попробуйте другое: русское, английское или японское.');
    } else if (!anime.length && !showOther) {
      html = messageOf('search', 'Аниме не нашлось', 'Но в TMDB есть другие фильмы и сериалы с таким названием.', more('tonal'));
    } else {
      html = `<div class="res">${anime.map(foundRow('anime')).join('')}</div>`;
      if (other.length) {
        html += showOther ? `<div><p class="sec" id="other" tabindex="-1">Не аниме</p><div class="res">${other.map(foundRow('other')).join('')}</div></div>`
          : more('text more-line');
      }
      html += SOURCE;
    }
    $('found').innerHTML = html;
  }

  async function runSearch() {
    clearTimeout(timer);
    const signal = startRequest();
    found = null;
    showOther = false;
    if (!query) { $('found').innerHTML = HINT; return; }
    $('found').innerHTML = SKELETON;
    try {
      const result = await searchTitles(client(), query, signal);
      if (signal.aborted) return;
      found = result;
      showFound();
    } catch (e) {
      if (!signal.aborted) $('found').innerHTML = errorOf(e, 'retrySearch');
    }
  }

  // ---------- Сезоны ----------

  const factsOf = (x) => ['Сериал', x.year];

  async function openShow(x) {
    picked = x;
    show = null;
    const signal = startRequest();
    open(`<form novalidate>${topOf('Выберите сезон', true)}<div class="ed-body">${headOf(x, factsOf(x))}<div id="found">${SKELETON}</div></div></form>`);
    $('adder-title').focus();
    try {
      const result = await loadShow(client(), x.id, signal);
      if (signal.aborted) return;
      show = result;
    } catch (e) {
      if (!signal.aborted) $('found').innerHTML = errorOf(e, 'retryShow');
      return;
    }
    const only = show.seasons.length === 1 && !show.seasons[0].parts.length && !show.special ? show.seasons[0] : null;
    if (only && !findAdded(getItems(), only.tmdb).inside) choose(only, openSearch);
    else showSeasons();
  }

  function openSeasons() {
    open(`<form novalidate>${topOf('Выберите сезон', true)}<div class="ed-body">${headOf(show, factsOf(show))}<div id="found"></div></div></form>`);
    showSeasons();
    $('adder-title').focus();
  }

  function showSeasons() {
    choices = [];
    const row = (x, label = x.label) => {
      const { inside, parts } = findAdded(getItems(), x.tmdb);
      const amount = x.upcoming ? 'ещё не вышел' : x.airing ? 'выходит' : episodes(x.total);
      const size = x.count ? `${seasons(x.count)} · ${amount}` : x.range && !x.airing ? `Серии ${x.range.join('–')}` : amount;
      choices.push(x);
      return rowOf({
        title: label, letter: show.title, poster: x.poster,
        lines: [(x.range ? [size, x.year] : [x.count ? '' : x.year, size]).filter(Boolean).join(' · ')],
        added: inside ? `В списке: ${labelOf(STATUSES, inside.status)}` : parts.length ? 'В списке по частям' : '',
        off: inside || parts.length,
      }, `data-choice="${choices.length - 1}"`);
    };
    const block = (title, rows, text = '') => (rows ? `<div><p class="sec">${esc(title)}</p>${text}<div class="res">${rows}</div></div>` : '');
    const split = '<p class="text split">В TMDB это один сезон, но показ прерывался. Можно добавить части отдельно.</p>';

    let html = show.seasons.length >= MANY_SEASONS ? `<div class="res">${row(show.whole)}</div>` : '';
    let plain = '';
    for (const s of show.seasons) {
      if (!s.parts.length) { plain += row(s); continue; }
      html += block('Сезоны', plain) + block(s.label, s.parts.map((p) => row(p)).join('') + row(s, 'Весь сезон'), split);
      plain = '';
    }
    html += block('Сезоны', plain) + block('Другое', show.special ? row(show.special) : '');
    $('found').innerHTML = html ? html + SOURCE : messageOf('search', 'Сезонов пока нет', 'TMDB ещё не знает ни одного сезона этого сериала.');
  }

  function choose(choice, back) {
    stop();
    dialog.close();
    openForm(choice, back);
  }

  // ---------- Действия ----------

  const actions = {
    close: () => dialog.close(),
    back: openSearch,
    key: openKey,
    removeKey() {
      const old = loadKey();
      removeKey();
      openAbout();
      onKey();
      say('Ключ удалён', () => { saveKey(old); onKey(); if (dialog.open) openAbout(); });
    },
    eye(b) {
      const input = $('tmdb-key');
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      b.setAttribute('aria-pressed', visible);
    },
    clear() {
      query = '';
      $('tmdb-q').value = '';
      $('tmdb-clear').hidden = true;
      runSearch();
      $('tmdb-q').focus();
    },
    other() { showOther = true; showFound(); $('other')?.focus({ preventScroll: Boolean(found.anime.length) }); },
    retrySearch: runSearch,
    retryShow: () => openShow(picked),
  };

  dialog.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.do) actions[d.do](b);
    else if (d.choice) choose(choices[d.choice], openSeasons);
    else if (d.list) {
      const x = found[d.list][d.i];
      if (x.kind === 'movie') choose(movieChoice(x), openSearch);
      else openShow(x);
    }
  });
  dialog.addEventListener('input', (e) => {
    if (e.target.id === 'tmdb-key') {
      e.target.removeAttribute('aria-invalid');
      $('key-help').textContent = 'Подойдёт и ключ API, и токен доступа для чтения';
    }
    if (e.target.id !== 'tmdb-q') return;
    const next = e.target.value.trim();
    $('tmdb-clear').hidden = !e.target.value;
    if (next === query) return;
    query = next;
    request?.abort();
    clearTimeout(timer);
    timer = setTimeout(runSearch, query ? 400 : 0);
  });
  dialog.addEventListener('submit', (e) => {
    e.preventDefault();
    if ($('tmdb-key')) submitKey();
    else if ($('tmdb-q') && !found) runSearch();
  });
  dialog.addEventListener('close', () => { stop(); if (!dialog.open) afterKey = null; });

  return {
    start() {
      afterKey = null;
      query = '';
      found = null;
      showOther = false;
      if (loadKey()) openSearch(); else openKey();
    },
    about: openAbout,
    connect(next) { afterKey = next; openKey(); },
  };
}
