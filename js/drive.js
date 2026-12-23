// Запросы к Google Диску. Без DOM и хранилища.
// Доступ drive.file: приложение видит только файлы, которые создало само.

const FILE = 'anime-library.json';
const KEY_FILE = 'anime-library-key.json';
const FOLDER = 'Аниметека';
const JSON_TYPE = 'application/json';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const FIELDS = 'id,headRevisionId,md5Checksum,trashed,createdTime,appProperties';

// kind: 'login' (доступ кончился), 'denied' (нет разрешения), 'missing', 'full' (нет места), 'offline', 'server'.
export class DriveError extends Error {
  constructor(kind, message = kind) {
    super(message);
    this.kind = kind;
  }
}

async function failure(response) {
  const reason = await response.json().then((x) => x.error?.errors?.[0]?.reason ?? x.error?.status ?? '', () => '');
  const message = `Ответ ${response.status} ${reason}`;
  if (response.status === 401) return new DriveError('login', message);
  if (response.status === 404) return new DriveError('missing', message);
  if (/accessNotConfigured|SERVICE_DISABLED/.test(reason)) return new DriveError('api', message);
  if (/storageQuota/i.test(reason)) return new DriveError('full', message);
  if (response.status === 403 && !/rateLimit/i.test(reason)) return new DriveError('denied', message);
  return new DriveError('server', message);
}

const infoOf = (file) => ({
  id: file.id,
  rev: file.headRevisionId ?? file.md5Checksum,
  role: file.trashed ? 'trashed' : file.appProperties?.role ?? '',
  reason: file.appProperties?.reason ?? '',
  count: Number(file.appProperties?.count) || 0,
  createdAt: Date.parse(file.createdTime) || 0,
});

export function createDrive(token, api, timeout = 30_000) {
  async function send(path, { method = 'GET', body, type = JSON_TYPE } = {}) {
    try {
      const response = await fetch(`${api}${path}`, {
        method, body, cache: 'no-store', signal: AbortSignal.timeout(timeout),
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': type }) },
      });
      if (!response.ok) throw await failure(response);
      return await response.text();
    } catch (e) {
      if (e instanceof DriveError) throw e;
      throw new DriveError('offline', e.message);
    }
  }
  const json = async (...args) => JSON.parse(await send(...args));

  async function list(role) {
    const files = [];
    let page = '';
    do {
      const query = new URLSearchParams({
        q: `appProperties has { key='role' and value='${role}' } and trashed=false`,
        fields: `nextPageToken,files(${FIELDS})`, orderBy: 'createdTime', pageSize: '100', ...(page && { pageToken: page }),
      });
      const part = await json(`/drive/v3/files?${query}`);
      files.push(...part.files.map(infoOf));
      page = part.nextPageToken ?? '';
    } while (page);
    return files.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  }

  const meta = async (id) => infoOf(await json(`/drive/v3/files/${id}?fields=${FIELDS}`));
  const patch = async (id, change) => infoOf(await json(`/drive/v3/files/${id}?fields=${FIELDS}`, { method: 'PATCH', body: JSON.stringify(change) }));

  async function folder() {
    const [found] = await list('folder');
    if (found) return found.id;
    const made = await json(`/drive/v3/files?fields=${FIELDS}`, { method: 'POST', body: JSON.stringify({ name: FOLDER, mimeType: FOLDER_TYPE, appProperties: { role: 'folder' } }) });
    return made.id;
  }

  // Описание и содержимое уходят одним запросом: пустого файла после обрыва не останется.
  async function upload(name, role, text) {
    const edge = `anime-${crypto.randomUUID()}`;
    const about = JSON.stringify({ name, mimeType: JSON_TYPE, parents: [await folder()], appProperties: { role } });
    const body = `--${edge}\r\nContent-Type: ${JSON_TYPE}; charset=UTF-8\r\n\r\n${about}\r\n--${edge}\r\nContent-Type: ${JSON_TYPE}\r\n\r\n${text}\r\n--${edge}--`;
    return infoOf(await json(`/upload/drive/v3/files?uploadType=multipart&fields=${FIELDS}`, { method: 'POST', body, type: `multipart/related; boundary=${edge}` }));
  }

  return {
    account: async () => (await json('/drive/v3/about?fields=user(emailAddress)')).user?.emailAddress ?? '',
    mains: () => list('main'),
    meta,
    read: (id) => send(`/drive/v3/files/${id}?alt=media`),
    write: async (id, text) => infoOf(await json(`/upload/drive/v3/files/${id}?uploadType=media&fields=${FIELDS}`, { method: 'PATCH', body: text })),

    create: (text) => upload(FILE, 'main', text),
    keys: () => list('key'),
    createKey: (text) => upload(KEY_FILE, 'key', text),

    copies: async () => (await list('backup')).reverse(),
    copy: async (id, { reason, count, name }, role = 'backup') => infoOf(await json(`/drive/v3/files/${id}/copy?fields=${FIELDS}`, {
      method: 'POST', body: JSON.stringify({ name: `anime-library-${name}.json`, parents: [await folder()], appProperties: { role, reason, count: String(count) } }),
    })),
    setAside: (id) => patch(id, { name: 'anime-library-второй-файл.json', appProperties: { role: 'backup', reason: 'merge' } }),
    trash: (id) => patch(id, { trashed: true }), // Из корзины файл можно вернуть ещё 30 дней.
  };
}
