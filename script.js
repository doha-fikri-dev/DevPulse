'use strict';
/* DevPulse: all data comes live from the GitHub REST API and the Hacker News API. No tokens. */
const GH = 'https://api.github.com';
const HN = 'https://hacker-news.firebaseio.com/v0';
const LANGS = ['All', 'JavaScript', 'TypeScript', 'Python', 'Java', 'Go', 'Rust', 'C++', 'C#', 'PHP', 'Swift', 'Kotlin'];
const CATEGORIES = ['All', 'AI', 'Web Development', 'Programming', 'Technology'];
const RULES = { // title keywords; anything unmatched is "Technology"
  'AI': /\b(ai|a\.i\.|llms?|gpt|claude|gemini|openai|anthropic|machine learning|neural|agents?|models?)\b/i,
  'Web Development': /\b(web|css|html|javascript|typescript|react|vue|svelte|browsers?|frontend|http|node(\.js)?|wasm)\b/i,
  'Programming': /\b(programming|code|coding|compilers?|rust|python|golang|java|c\+\+|git|linux|database|sql|api|software|developers?|open.source)\b/i
};
const TITLES = {
  dashboard: ['Welcome to DevPulse', 'What developers are building and reading right now.', 'Search repositories…'],
  trending: ['Trending repositories', 'Most starred repositories created in the last 30 days.', 'Search new repositories…'],
  developers: ['Developer search', 'Look up any GitHub user.', 'Enter a GitHub username…'],
  news: ['Technology news', 'From the current Hacker News top stories.', 'Filter headlines…'],
  favorites: ['Favorites', 'Saved in this browser.', 'Filter favorites…']
};

/* ---------- Storage (guarded: it can be unavailable or corrupted) ---------- */
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* keep working in memory */ } }
};
let favorites = store.get('devpulse:favorites', {});
const state = { view: 'dashboard', lang: 'All', sort: 'desc', repoQuery: '', category: 'All', newsQuery: '', favQuery: '', user: '' };
const items = new Map(); // every rendered item, so it can be favorited
let renderId = 0;        // guards against slow, outdated responses

/* ---------- Helpers ---------- */
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = url => /^https?:\/\//i.test(url || '') ? esc(url) : '#';
const num = n => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);
const link = (url, text) => `<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const options = (list, current) => list.map(o => `<option ${o === current ? 'selected' : ''}>${o}</option>`).join('');
const skeletons = (n = 6) => `<div class="grid" role="status" aria-label="Loading">${'<div class="skeleton"></div>'.repeat(n)}</div>`;
const empty = text => `<p class="card muted">${text}</p>`;
const errorBox = err => `<div class="card error" role="alert">${esc(err.message)}<br><button class="btn" data-action="retry">Try again</button></div>`;

/* ---------- Fetching, with a 5 minute cache to protect rate limits ---------- */
const cache = new Map();
async function getJSON(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.time < 300000) return hit.data;
  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(12000) }); }
  catch { throw new Error('Could not reach the server. Check your connection and try again.'); }
  if (res.status === 403 || res.status === 429) {
    const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
    const when = reset > Date.now() ? ` after ${new Date(reset).toLocaleTimeString()}` : ' in a minute';
    throw new Error(`GitHub rate limit reached. Try again${when}.`);
  }
  if (res.status === 404) throw new Error('Not found. Check the spelling and try again.');
  if (!res.ok) throw new Error(`Request failed (HTTP ${res.status}).`);
  const data = await res.json();
  cache.set(url, { time: Date.now(), data });
  return data;
}

function fetchRepos(lang = 'All', query = '') {
  const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  let q = `${query} created:>${since}`.trim();
  if (lang !== 'All') q += ` language:"${lang}"`;
  return getJSON(`${GH}/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=30`);
}

async function fetchNews() {
  const ids = await getJSON(`${HN}/topstories.json`);
  const results = await Promise.allSettled(ids.slice(0, 80).map(id => getJSON(`${HN}/item/${id}.json`)));
  const stories = results.map(r => r.value).filter(s => s && s.title && !s.dead && !s.deleted);
  if (!stories.length) throw new Error('No stories could be loaded from Hacker News.');
  return stories;
}
const categoryOf = story => Object.keys(RULES).find(name => RULES[name].test(story.title)) || 'Technology';

/* ---------- Cards ---------- */
function star(key, type, data) {
  items.set(key, { type, data });
  const on = key in favorites;
  return `<button class="star" data-fav="${esc(key)}" aria-pressed="${on}" aria-label="Favorite">${on ? '★' : '☆'}</button>`;
}
function repoCard(r) {
  return `<article class="card repo">
    <div class="row"><img class="avatar" src="${safeUrl(r.owner.avatar_url)}" alt="" loading="lazy">
      <div style="flex:1;min-width:0"><strong>${link(r.html_url, esc(r.name))}</strong><div class="muted">${esc(r.owner.login)}</div></div>
      ${star('repo:' + r.id, 'repo', r)}</div>
    <p>${esc(r.description || 'No description provided.')}</p>
    <div class="meta"><span>${esc(r.language || 'No language')}</span><span>★ ${num(r.stargazers_count)} stars</span><span>${num(r.forks_count)} forks</span>${link(r.html_url, 'View on GitHub')}</div>
  </article>`;
}
function newsCard(s) {
  const discussion = `https://news.ycombinator.com/item?id=${Number(s.id)}`;
  return `<article class="card news">
    <div class="row"><strong>${link(s.url || discussion, esc(s.title))}</strong>${star('news:' + s.id, 'news', s)}</div>
    <div class="meta"><span>by ${esc(s.by)}</span><span>${new Date(s.time * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })}</span><span>${Number(s.score) || 0} points</span><span>${categoryOf(s)}</span>${link(discussion, 'Discussion')}</div>
  </article>`;
}
function profileCard(u) {
  return `<article class="card profile"><img src="${safeUrl(u.avatar_url)}" alt="Avatar of ${esc(u.login)}">
    <div><div class="row"><h2 style="margin:0">${esc(u.name || u.login)}</h2>${star('dev:' + u.id, 'dev', u)}</div>
      <p class="muted">@${esc(u.login)}${u.location ? ', ' + esc(u.location) : ''}</p>
      <p>${esc(u.bio || 'No biography.')}</p>
      <div class="meta"><span>${num(u.followers)} followers</span><span>${num(u.following)} following</span><span>${num(u.public_repos)} public repos</span>${link(u.html_url, 'GitHub profile')}</div>
    </div></article>`;
}
const grid = (list, card, message) => list.length ? `<div class="grid">${list.map(card).join('')}</div>` : empty(message);

/* ---------- Views ---------- */
// Each section loads on its own, so one failing API never blanks the others.
async function fill(selector, load, render) {
  const id = renderId, el = $(selector);
  el.innerHTML = skeletons(3);
  try { const data = await load(); if (id === renderId) el.innerHTML = render(data); }
  catch (err) { if (id === renderId) el.innerHTML = errorBox(err); }
}

const views = {
  dashboard() {
    $('#view').innerHTML = `<div class="toolbar"><a class="btn" href="#trending">Explore repositories</a><a class="btn" href="#developers">Find a developer</a><a class="btn" href="#news">Read the news</a></div>
      <div id="ghStats"></div><h2>Popular languages</h2><div id="langs"></div>
      <div class="split"><section><h2>Trending repositories</h2><div id="topRepos"></div></section>
      <section><h2>Latest technology news</h2><div id="topNews"></div></section></div>`;
    const repos = fetchRepos(); // one request shared by three sections
    fill('#ghStats', () => repos, d => {
      const sum = key => d.items.reduce((total, r) => total + r[key], 0);
      return `<div class="grid stats">${[
        [d.total_count, 'repositories created in 30 days'], [sum('stargazers_count'), 'stars across the top 30'],
        [sum('forks_count'), 'forks across the top 30'], [new Set(d.items.map(r => r.owner.login)).size, 'developers and orgs in the top 30']
      ].map(([value, label]) => `<div class="card stat"><strong>${num(value)}</strong><span class="muted">${label}</span></div>`).join('')}</div>`;
    });
    fill('#langs', () => repos, d => {
      const counts = {};
      d.items.forEach(r => { if (r.language) counts[r.language] = (counts[r.language] || 0) + 1; });
      const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6);
      return top.length ? `<div class="card">${top.map(([name, n]) => `<a class="bar" href="#trending" data-lang="${esc(name)}"><span>${esc(name)}</span><i style="width:${n / top[0][1] * 100}%"></i><span>${n}</span></a>`).join('')}</div>` : empty('No language data.');
    });
    fill('#topRepos', () => repos, d => grid(d.items.slice(0, 4), repoCard, 'No repositories found.'));
    fill('#topNews', fetchNews, list => grid([...list].sort((a, b) => b.time - a.time).slice(0, 5), newsCard, 'No news found.'));
  },

  trending() {
    const langs = LANGS.includes(state.lang) ? LANGS : [...LANGS, state.lang];
    $('#view').innerHTML = `<div class="toolbar"><label>Language <select id="lang">${options(langs, state.lang)}</select></label>
      <label>Sort <select id="sort"><option value="desc">Most stars</option><option value="asc">Fewest stars</option></select></label>
      ${state.repoQuery ? `<button class="btn" data-action="clear">Clear “${esc(state.repoQuery)}”</button>` : ''}</div><div id="results"></div>`;
    $('#sort').value = state.sort; // re-orders the 30 most starred results
    fill('#results', () => fetchRepos(state.lang, state.repoQuery), d => {
      const list = [...d.items].sort((a, b) => (b.stargazers_count - a.stargazers_count) * (state.sort === 'desc' ? 1 : -1));
      return grid(list, repoCard, 'No repositories match. Try another language or search.');
    });
  },

  developers() {
    $('#view').innerHTML = '<div id="profile" class="toolbar" style="display:block"></div><div id="userRepos"></div>';
    if (!state.user) { $('#profile').innerHTML = empty('Type a username in the search box above, for example torvalds.'); return; }
    const user = encodeURIComponent(state.user);
    fill('#profile', () => getJSON(`${GH}/users/${user}`), profileCard);
    fill('#userRepos', () => getJSON(`${GH}/users/${user}/repos?per_page=100&sort=pushed`), list =>
      '<h2>Popular repositories</h2><p class="muted toolbar">Top by stars among the 100 most recently updated.</p>' +
      grid(list.sort((a, b) => b.stargazers_count - a.stargazers_count).slice(0, 6), repoCard, 'No public repositories.'));
  },

  news() {
    $('#view').innerHTML = `<div class="toolbar">${CATEGORIES.map(c => `<button class="btn ${c === state.category ? 'active' : ''}" data-category="${c}" aria-pressed="${c === state.category}">${c}</button>`).join('')}</div><div id="results"></div>`;
    const query = state.newsQuery.toLowerCase();
    fill('#results', fetchNews, list => grid(list.filter(s =>
      (state.category === 'All' || categoryOf(s) === state.category) && s.title.toLowerCase().includes(query)
    ), newsCard, 'No stories match. Choose another category or clear the search.'));
  },

  favorites() {
    const query = state.favQuery.toLowerCase();
    const saved = Object.values(favorites).filter(f => JSON.stringify(f.data).toLowerCase().includes(query));
    const section = (title, type, card) => {
      const list = saved.filter(f => f.type === type).map(f => f.data);
      return list.length ? `<h2>${title}</h2>${grid(list, card)}` : '';
    };
    $('#view').innerHTML = section('Repositories', 'repo', repoCard) + section('Developers', 'dev', profileCard) + section('News', 'news', newsCard)
      || `<div class="toolbar">${empty('Nothing here. Select ☆ on a repository, developer or story to save it.')}</div>`;
  }
};

function render() {
  renderId++;
  const name = location.hash.slice(1);
  state.view = Object.hasOwn(views, name) ? name : 'dashboard';
  const [title, subtitle, placeholder] = TITLES[state.view];
  $('#title').textContent = title;
  $('#subtitle').textContent = subtitle;
  $('#searchInput').placeholder = placeholder;
  $('#searchInput').value = { trending: state.repoQuery, developers: state.user, news: state.newsQuery, favorites: state.favQuery }[state.view] || '';
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('active', a.hash === '#' + state.view));
  views[state.view]();
}
// Switching the hash triggers render(); if already there, render directly.
const go = view => location.hash === '#' + view ? render() : (location.hash = view);

/* ---------- Events ---------- */
$('#searchForm').addEventListener('submit', event => {
  event.preventDefault();
  const query = $('#searchInput').value.trim();
  if (state.view === 'developers') { state.user = query.replace(/^@/, ''); render(); }
  else if (state.view === 'news') { state.newsQuery = query; render(); }
  else if (state.view === 'favorites') { state.favQuery = query; render(); }
  else { state.repoQuery = query; go('trending'); }
});
document.addEventListener('change', event => {
  if (event.target.id === 'lang') { state.lang = event.target.value; render(); }
  if (event.target.id === 'sort') { state.sort = event.target.value; render(); }
});
document.addEventListener('click', event => {
  const el = event.target.closest('[data-fav],[data-category],[data-action],[data-lang]');
  if (!el) return;
  const { fav, category, action, lang } = el.dataset;
  if (fav) {
    if (fav in favorites) delete favorites[fav]; else favorites[fav] = items.get(fav);
    store.set('devpulse:favorites', favorites);
    document.querySelectorAll('[data-fav]').forEach(b => {
      if (b.dataset.fav !== fav) return;
      b.textContent = fav in favorites ? '★' : '☆';
      b.setAttribute('aria-pressed', fav in favorites);
    });
    $('#favCount').textContent = Object.keys(favorites).length;
    if (state.view === 'favorites') render();
  }
  if (category) { state.category = category; render(); }
  if (lang) { state.lang = lang; state.repoQuery = ''; }
  if (action === 'clear') { state.repoQuery = ''; render(); }
  if (action === 'retry') render();
});
$('#refreshBtn').addEventListener('click', () => { cache.clear(); render(); });
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('#themeBtn').textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
  store.set('devpulse:theme', theme);
}
$('#themeBtn').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
window.addEventListener('hashchange', render);

setTheme(store.get('devpulse:theme', 'dark'));
$('#favCount').textContent = Object.keys(favorites).length;
render();
