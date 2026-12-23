// Синхронизация списка с файлом на Google Диске. Без DOM: всё внешнее передаётся снаружи.
import { normalizeLibrary, today } from './library.js';
import { compareCopy, mergeLibraries, restoreCopy, sameLibrary } from './merge.js';
import { DriveError } from './drive.js';

const KEEP = 14; // Сколько копий хранить.
const MANY = 10; // Столько записей сразу обычно не удаляют: сначала делаем копию.
const TRIES = 5;

// kind: 'broken', 'newer', 'account' (вошли в другой аккаунт), 'local' (на устройстве нет места) и виды из DriveError.
export class SyncError extends Error {
  constructor(kind, message = kind) {
    super(message);
    this.kind = kind;
  }
}

// Файл с Диска проверяем строже, чем копию от пользователя: пропавшая при чтении запись стёрлась бы на всех устройствах.
export function readFile(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new SyncError('broken'); }
  if (raw?.version > 1) throw new SyncError('newer');
  let lib;
  try { lib = normalizeLibrary(raw); } catch { throw new SyncError('broken'); }
  const ids = new Set(raw.items.map((x) => x?.id));
  if (lib.items.length !== raw.items.length || lib.items.some((x) => !ids.has(x.id)) || lib.left.length !== (raw.left ?? []).length) throw new SyncError('broken');
  return lib;
}

// Повреждённый файл ключа уступает любому ключу с устройства.
function readKey(text) {
  try {
    const { key, at } = JSON.parse(text);
    if (typeof key === 'string' && Number.isFinite(at)) return { key, at };
  } catch { /* ниже */ }
  return { key: '', at: -1 };
}

// Новее тот, что изменён позже. При равном времени остаётся первый, если он не пустой.
const newerKey = (a, b) => (b.at > a.at || (b.at === a.at && !a.key) ? b : a);
const sameKey = (a, b) => a.key === b.key && a.at === b.at;

const missingFrom = (a, b) => {
  const ids = new Set(b.items.map((x) => x.id));
  return a.items.filter((x) => !ids.has(x.id)).length;
};

// getLibrary: свежий список с устройства; commit(lib): записать его, false при неудаче.
// load/save: что устройство помнит о синхронизации; auth.token(): действующий доступ или '';
// connect(token): клиент Диска; lock: чтобы две вкладки не синхронизировали одновременно.
// keys: ключ TMDB на устройстве, load() и save({ key, at }).
export function createSync({ getLibrary, commit, load, save, auth, connect, onState, keys, now = Date.now, lock = (work) => work() }) {
  let state = { kind: load() ? 'ok' : 'off' };
  let running = null;
  let fresh = true; // После открытия файл читаем всегда: правки могли остаться с прошлого раза.
  let dirty = false;
  let recent = new Set(); // Записи, изменённые после начала обмена.

  const set = (kind) => { state = { kind }; onState(state); };
  const note = (change) => { const old = load(); if (old) save({ ...old, ...change }); };
  const stampOf = () => {
    const d = new Date(now());
    return `${today(d)}-${[d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join('')}`;
  };

  function client() {
    const token = auth.token();
    if (!token) throw new DriveError('login');
    return connect(token);
  }

  async function backup(drive, id, reason, count) {
    await drive.copy(id, { reason, count, name: stampOf() });
    const old = (await drive.copies()).slice(KEEP);
    for (const x of old) await drive.trash(x.id).catch(() => {}); // Лишняя копия не мешает.
  }

  async function backupBefore(drive, id, remote, next, reason) {
    const day = today(new Date(now()));
    if (reason) await backup(drive, id, reason, remote.items.length);
    else if (missingFrom(remote, next) > MANY) await backup(drive, id, 'many', remote.items.length);
    else if (load()?.backupDay !== day) {
      const done = (await drive.copies()).some((x) => x.reason === 'day' && today(new Date(x.createdAt)) === day);
      if (!done) await backup(drive, id, 'day', remote.items.length);
    } else return;
    note({ backupDay: day });
  }

  // Если два устройства подключились одновременно, файлов может стать два. Остаётся старший, остальные вливаются в него.
  async function findMain(drive) {
    const [main, ...others] = await drive.mains();
    for (const x of others) {
      let extra = null;
      try { extra = readFile(await drive.read(x.id)); } catch (e) { if (e.kind !== 'broken') throw e; }
      if (extra) {
        if (!commit(mergeLibraries(getLibrary(), extra))) throw new SyncError('local');
        await exchange(drive, main.id);
      }
      await drive.setAside(x.id);
    }
    return main ?? null;
  }

  // Чтение, объединение, запись. На Диск пишем только список, в котором есть всё прочитанное оттуда.
  // force: если файл повреждён, записать вместо него список с устройства.
  async function exchange(drive, id, { reason = '', force = false } = {}) {
    for (let i = 0; i < TRIES; i += 1) {
      const seen = await drive.meta(id);
      if (seen.role !== 'main') throw new DriveError('missing');
      const text = await drive.read(id);
      let remote = null;
      try { remote = readFile(text); } catch (e) { if (!force || e.kind !== 'broken') throw e; }
      const mine = getLibrary();
      const next = remote ? mergeLibraries(mine, remote) : mine;
      if (!sameLibrary(next, mine) && !commit(next)) throw new SyncError('local');
      if (remote && sameLibrary(next, remote)) return seen.rev;
      if (remote) await backupBefore(drive, id, remote, next, reason);
      // Google не умеет отклонять запись поверх чужой, поэтому сверяемся до неё и после.
      if ((await drive.meta(id)).rev !== seen.rev) continue;
      const written = await drive.write(id, JSON.stringify(next));
      if ((await drive.meta(id)).rev === written.rev) return written.rev;
      reason = '';
    }
    throw new DriveError('server', 'Файл постоянно меняется');
  }

  // Ключ TMDB лежит отдельным файлом, чтобы не попасть в список и его копии.
  async function shareKey(drive) {
    if (!keys) return;
    const [file, ...others] = await drive.keys();
    if (!file) {
      const mine = keys.load();
      if (!mine.key) return;
      const made = await drive.createKey(JSON.stringify(mine));
      note({ keyRev: made.rev, keyAt: mine.at });
      return;
    }
    const { keyRev, keyAt } = load();
    if (!others.length && file.rev === keyRev && keys.load().at === keyAt) return;
    const found = [];
    for (const x of [file, ...others]) found.push(readKey(await drive.read(x.id)));
    const mine = keys.load();
    const best = newerKey(found.reduce(newerKey), mine);
    if (!sameKey(best, mine)) {
      try { keys.save(best); } catch { throw new SyncError('local'); }
    }
    const rev = sameKey(best, found[0]) ? file.rev : (await drive.write(file.id, JSON.stringify(best))).rev;
    for (const x of others) await drive.trash(x.id);
    note({ keyRev: rev, keyAt: best.at });
  }

  async function checkAccount(drive) {
    const { account } = load();
    const real = await drive.account();
    if (!account || !real || real === account) return;
    auth.forget();
    throw new SyncError('account');
  }

  async function round() {
    const drive = client();
    const { fileId, rev } = load();
    let id = fileId;
    const seen = await drive.meta(id).catch((e) => { if (e.kind === 'missing') return null; throw e; });
    if (fresh || seen?.role !== 'main') {
      const main = await findMain(drive); // Файл могли создать заново на другом устройстве.
      if (!main) throw new DriveError('missing');
      id = main.id;
    } else if (!dirty && seen.rev === rev) {
      await shareKey(drive);
      return;
    }
    dirty = false;
    recent = new Set();
    const last = await exchange(drive, id);
    fresh = false;
    note({ fileId: id, rev: last, pending: [...recent] });
    await shareKey(drive);
  }

  async function run(work) {
    while (running) await running;
    set('sync');
    running = (async () => {
      try {
        await lock(work);
        if (!load()) { set('off'); return true; }
        note({ at: now() });
        set('ok');
        return true;
      } catch (e) {
        fresh = true;
        if (e.kind === 'login') auth.forget();
        if (!e.kind) console.error('Синхронизация не удалась', e);
        set({ offline: 'wait', denied: 'login' }[e.kind] ?? e.kind ?? 'server');
        return false;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  // Правка пришла, пока шёл обмен: отправляем сразу следом.
  async function sync(signedIn = false) {
    if (!load()) return false;
    if (running) return running;
    if (!auth.token()) { set('login'); return false; }
    const ok = await run(async () => {
      if (signedIn) await checkAccount(client());
      await round();
    });
    return ok && dirty && load() ? sync() : ok;
  }

  function remember(fileId, account, rev) {
    save({ fileId, account, rev, pending: [], at: now(), backupDay: '' });
    fresh = false;
    dirty = false;
    set('ok');
  }

  return {
    state: () => ({ ...state, ...load(), pending: load()?.pending?.length ?? 0 }),
    sync,

    // Пользователь изменил записи с этими ID.
    changed(ids) {
      const old = load();
      if (!old) return;
      dirty = true;
      for (const id of ids) recent.add(id);
      note({ pending: [...new Set([...(old.pending ?? []), ...ids])] });
    },

    // Первое подключение. Возвращает итог или вопрос с числами; до ответа ничего не меняется.
    async connect() {
      const drive = client();
      const account = await drive.account();
      const [main, ...others] = await drive.mains();
      const mine = getLibrary();
      if (!main) {
        const made = await drive.create(JSON.stringify(mine));
        const first = (await drive.mains())[0] ?? made;
        remember(made.id, account, made.rev);
        await shareKey(drive).catch(() => {}); // Не вышло: повторит следующая синхронизация.
        if (first.id !== made.id) { fresh = true; await run(async () => { const x = await findMain(drive); note({ fileId: x.id }); }); }
        return { kind: 'sent', total: getLibrary().items.length };
      }
      const text = await drive.read(main.id);
      let remote;
      try { remote = readFile(text); } catch (e) {
        remember(main.id, account, '');
        fresh = true;
        set(e.kind);
        return { kind: e.kind };
      }
      const finish = async (kind, options) => {
        const rev = await exchange(drive, main.id, options);
        remember(main.id, account, rev);
        await shareKey(drive).catch(() => {});
        if (others.length) { fresh = true; await run(() => findMain(drive)); }
        return { kind, total: getLibrary().items.length };
      };
      if (!mine.items.length) return finish('got');
      if (sameLibrary(mine, remote)) return finish('joined');
      const merged = mergeLibraries(mine, remote);
      const onlyMine = missingFrom(mine, remote);
      return {
        kind: 'choice', mine: mine.items.length, remote: remote.items.length, both: mine.items.length - onlyMine, merged: merged.items.length, onlyMine,
        merge: () => finish('joined', { reason: 'merge' }),
        async take() {
          const now2 = readFile(await drive.read(main.id));
          if (!commit(now2)) throw new SyncError('local');
          return finish('got');
        },
      };
    },

    // Файла на Диске нет: создать его из списка на устройстве.
    recreate: () => run(async () => {
      const drive = client();
      const found = await findMain(drive);
      const file = found ?? await drive.create(JSON.stringify(getLibrary()));
      note({ fileId: file.id, rev: '' });
      note({ rev: await exchange(drive, file.id), pending: [] });
    }),

    // Файл повреждён: откладываем его и пишем список с устройства.
    rewrite: () => run(async () => {
      const drive = client();
      const { fileId } = load();
      await drive.copy(fileId, { reason: 'broken', count: 0, name: `повреждён-${stampOf()}` }, 'broken');
      note({ rev: await exchange(drive, fileId, { force: true }), pending: [] });
    }),

    copies: () => client().copies(),
    async readCopy(id) {
      const copy = readFile(await client().read(id));
      return { copy, ...compareCopy(getLibrary(), copy) };
    },
    restore: (copy) => run(async () => {
      const drive = client();
      const { fileId } = load();
      try {
        await exchange(drive, fileId); // Сначала собираем все правки, чтобы они попали в копию.
        await backup(drive, fileId, 'restore', getLibrary().items.length);
      } catch (e) {
        if (e.kind !== 'broken') throw e;
        await drive.copy(fileId, { reason: 'broken', count: 0, name: `повреждён-${stampOf()}` }, 'broken');
      }
      if (!commit(restoreCopy(getLibrary(), copy, now()))) throw new SyncError('local');
      note({ rev: await exchange(drive, fileId, { force: true }), pending: [] });
    }),

    disconnect() {
      auth.forget();
      save(null);
      set('off');
    },
  };
}
