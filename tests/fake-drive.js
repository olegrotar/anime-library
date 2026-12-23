// Поддельный Google Диск для тестов: понимает те же запросы, что js/drive.js.
export function createFakeDrive({ now = () => Date.now(), account = 'anime.fan@example.com' } = {}) {
  const files = new Map();
  const log = [];
  let n = 0;
  const hooks = { before: null, after: null }; // before(request) может вернуть готовый ответ.
  const reply = (status, body) => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const error = (status, reason) => reply(status, { error: { code: status, errors: [{ reason }] } });
  const shown = ({ content, ...file }) => file;
  const put = (id, content) => { n += 1; Object.assign(files.get(id), { content, headRevisionId: `r${n}` }); };
  const add = (meta, content) => {
    n += 1;
    const id = `f${n}`;
    files.set(id, { id, trashed: false, appProperties: {}, createdTime: new Date(now() + n).toISOString(), ...meta });
    if (content !== undefined) put(id, content);
    return files.get(id);
  };

  function answer({ method, url, headers, body }) {
    const { pathname, searchParams } = new URL(url);
    if (!/^Bearer good/.test(headers.Authorization ?? headers.authorization ?? '')) return error(401, 'authError');
    if (pathname === '/drive/v3/about') return reply(200, { user: { emailAddress: account } });
    if (pathname === '/drive/v3/files' && method === 'GET') {
      const role = searchParams.get('q').match(/value='(\w+)'/)[1];
      return reply(200, { files: [...files.values()].filter((x) => !x.trashed && x.appProperties.role === role).map(shown) });
    }
    if (pathname === '/drive/v3/files' && method === 'POST') return reply(200, shown(add(JSON.parse(body))));
    if (pathname === '/upload/drive/v3/files' && method === 'POST') {
      const type = headers['Content-Type'] ?? headers['content-type'];
      const parts = body.split(`--${type.split('boundary=')[1]}`).slice(1, 3).map((p) => p.slice(p.indexOf('\r\n\r\n') + 4, -2));
      return reply(200, shown(add(JSON.parse(parts[0]), parts[1])));
    }
    const [, id, copy] = pathname.match(/\/files\/(\w+)(\/copy)?$/) ?? [];
    const file = files.get(id);
    if (!file) return error(404, 'notFound');
    if (copy) return reply(200, shown(add(JSON.parse(body), file.content)));
    if (method === 'GET') return searchParams.get('alt') === 'media' ? reply(200, file.content) : reply(200, shown(file));
    if (pathname.startsWith('/upload/')) put(id, body);
    else {
      const { appProperties, ...rest } = JSON.parse(body);
      Object.assign(file, rest, { appProperties: { ...file.appProperties, ...appProperties } });
    }
    return reply(200, shown(file));
  }

  async function handle(request) {
    log.push(`${request.method} ${new URL(request.url).pathname}`);
    const early = await hooks.before?.(request);
    if (early) return early;
    const result = answer(request);
    await hooks.after?.(request);
    return result;
  }

  return {
    files, log, hooks, handle, error,
    byRole: (role) => [...files.values()].filter((x) => x.appProperties.role === role && !x.trashed),
    main: () => [...files.values()].find((x) => x.appProperties.role === 'main' && !x.trashed),
    fetch: async (url, { method = 'GET', headers = {}, body } = {}) => {
      const { status, body: text } = await handle({ method, url: String(url), headers, body });
      return new Response(text, { status });
    },
  };
}
