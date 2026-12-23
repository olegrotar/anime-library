// Метки версий: в адресе каждого скрипта и стилей стоит отпечаток содержимого.
// Браузер берёт изменённый файл заново, а не из кеша, и не смешивает старые скрипты с новыми.
// Запуск перед публикацией: npm run stamp. Забытый запуск ловит tests/stamp.test.js.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (path) => new URL(`../${path}`, import.meta.url);
const text = (path) => readFileSync(at(path), 'utf8').replaceAll('\r\n', '\n');
const stamped = (path) => `${path}?v=${createHash('sha256').update(text(path)).digest('hex').slice(0, 10)}`;

export const current = () => text('index.html');

export function stamp(html) {
  const files = readdirSync(at('js')).filter((x) => x.endsWith('.js')).sort().map((x) => `js/${x}`);
  const imports = Object.fromEntries(files.map((x) => [`./${x}`, `./${stamped(x)}`]));
  const put = (page, pattern, value) => {
    if (!pattern.test(page)) throw new Error(`В index.html нет ${pattern}`);
    return page.replace(pattern, () => value);
  };
  let page = put(html, /<script type="importmap">[^<]*<\/script>/, `<script type="importmap">\n${JSON.stringify({ imports }, null, 1)}\n</script>`);
  page = put(page, /href="styles\.css[^"]*"/, `href="${stamped('styles.css')}"`);
  return put(page, /src="js\/app\.js[^"]*"/, `src="${stamped('js/app.js')}"`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(at('index.html'), stamp(current()));
  console.log('Метки обновлены');
}
