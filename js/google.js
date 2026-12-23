// Вход через Google. Доступ выдаёт библиотека Google в своём окне примерно на час; пароль приложение не видит.
import { GOOGLE_CLIENT_ID, GOOGLE_SCRIPT } from './config.js';
import { loadJson, saveJson } from './storage.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const KEY = 'google-access'; // Лежит в браузере до конца своего часа, чтобы не входить при каждом открытии.
const SPARE = 60_000;

// kind: 'popup' (окно закрыли), 'blocked' (браузер не открыл окно), 'denied', 'net', 'setup' (нет ID клиента).
export class LoginError extends Error {
  constructor(kind, message = kind) {
    super(message);
    this.kind = kind;
  }
}

let loading = null;
export function prepare() {
  loading ??= new Promise((done, fail) => {
    if (globalThis.google?.accounts?.oauth2) { done(); return; }
    const script = Object.assign(document.createElement('script'), { src: GOOGLE_SCRIPT, async: true, onload: done });
    script.onerror = () => { script.remove(); loading = null; fail(new LoginError('net')); };
    document.head.append(script);
  });
  return loading;
}

export function currentToken(now = Date.now()) {
  const saved = loadJson(KEY);
  return saved?.token && saved.until - SPARE > now ? saved.token : '';
}

export const forgetToken = () => saveJson(KEY, null);

// Вызывать только по нажатию: иначе браузер не даст открыть окно.
export async function login(hint = '') {
  if (!GOOGLE_CLIENT_ID) throw new LoginError('setup');
  await prepare();
  return new Promise((done, fail) => {
    const { oauth2 } = globalThis.google.accounts;
    const kinds = { popup_failed_to_open: 'blocked', popup_closed: 'popup' };
    oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID, scope: SCOPE, prompt: '', ...(hint && { login_hint: hint }),
      callback(answer) {
        if (answer.error || !answer.access_token || !oauth2.hasGrantedAllScopes(answer, SCOPE)) {
          fail(new LoginError('denied', answer.error));
          return;
        }
        saveJson(KEY, { token: answer.access_token, until: Date.now() + Number(answer.expires_in) * 1000 });
        done(answer.access_token);
      },
      error_callback: (e) => fail(new LoginError(kinds[e.type] ?? 'net', e.type)),
    }).requestAccessToken();
  });
}
