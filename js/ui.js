// Общие мелочи интерфейса для списка, формы и поиска в TMDB.

export const $ = (id) => document.getElementById(id);
export const labelOf = (list, id) => list.find((x) => x.id === id)?.label ?? '';
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;

const plural = (one, few, many) => (n) => {
  const form = new Intl.PluralRules('ru').select(n);
  return `${n} ${{ one, few }[form] ?? many}`;
};
export const episodes = plural('серия', 'серии', 'серий');
export const seasons = plural('сезон', 'сезона', 'сезонов');

export const posterOf = (x) => `<div class="poster"><span aria-hidden="true">${esc([...x.title][0].toUpperCase())}</span>${
  x.poster ? `<img src="${esc(x.poster)}" alt="" loading="lazy">` : ''}</div>`;

export const headOf = (x, facts) => `<div class="head">${posterOf(x)}<div><h3>${esc(x.title)}</h3>${
  x.originalTitle ? `<p>${esc(x.originalTitle)}</p>` : ''}<p>${facts.filter(Boolean).join(' · ')}</p></div></div>`;

export const messageOf = (name, title, hint, button = '') => `<div class="empty" role="status"><i>${icon(name)}</i><h2>${title}</h2><p>${hint}</p>${button}</div>`;
export const buttonOf = (kind, action, label) => `<button class="btn ${kind} st" type="button" data-do="${action}">${label}</button>`;
