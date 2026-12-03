import { api, toast, fmtBytes, fmtDate, fmtNumber, debounce, icon } from './common.js';

const state = {
  notes: [],
  subjects: [],
  semesters: [],
  totalNotes: 0,
  q: '',
  subject: '',
  semester: '',
  sort: 'newest',
};

const $ = (id) => document.getElementById(id);
const grid = $('grid');
const emptyBox = $('empty');

/* ---------------------------------- boot --------------------------------- */

$('year').textContent = String(new Date().getFullYear());
renderSkeletons();
bindEvents();
loadAll();

async function loadAll() {
  updateStats({ notes: 0, downloads: 0 });
  try {
    const [meta, stats, notes] = await Promise.all([
      api('/api/notes/meta'),
      api('/api/stats'),
      api('/api/notes?sort=newest'),
    ]);
    state.subjects = meta.subjects || [];
    state.semesters = meta.semesters || [];
    state.notes = notes.notes || [];
    state.totalNotes = stats.notes || 0;
    renderStats(stats);
    renderChips();
    fillSemesters();
    renderNotes();
  } catch (error) {
    showEmpty('Could not load the library', error.message || 'Please refresh the page.');
    toast(error.message || 'Could not load notes.', 'error');
  }
  checkOwner();
}

async function checkOwner() {
  try {
    const { owner } = await api('/api/auth/me');
    if (!owner) {
      $('navLogin').hidden = false;
      return;
    }
    $('navLogin').hidden = true;
    $('navAdmin').hidden = false;
    const foot = $('footLogin');
    foot.textContent = 'Owner dashboard →';
    foot.href = '/admin';
  } catch {
    $('navLogin').hidden = false;
  }
}

/* --------------------------------- events -------------------------------- */

function bindEvents() {
  $('searchForm').addEventListener('submit', (event) => {
    event.preventDefault();
    state.q = $('search').value.trim();
    loadNotes();
  });

  $('search').addEventListener(
    'input',
    debounce((event) => {
      state.q = event.target.value.trim();
      loadNotes();
    }, 260),
  );

  $('chips').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-subject]');
    if (!button) return;
    state.subject = button.dataset.subject || '';
    renderChips();
    loadNotes();
  });

  $('semester').addEventListener('change', (event) => {
    state.semester = event.target.value;
    loadNotes();
  });

  $('sort').addEventListener('change', (event) => {
    state.sort = event.target.value;
    loadNotes();
  });

  $('clearFilters').addEventListener('click', resetFilters);

  $('search').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.target.value = '';
      state.q = '';
      loadNotes();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    event.preventDefault();
    $('search').focus();
  });

  grid.addEventListener('click', (event) => {
    const link = event.target.closest('a.download-link');
    if (!link) return;
    const card = link.closest('.card');
    const note = state.notes.find((item) => item.id === card?.dataset.id);
    if (!note) return;
    note.downloads += 1;
    const badge = card.querySelector('.downloads .n');
    if (badge) badge.textContent = fmtNumber(note.downloads);
    const stat = $('statDownloads');
    stat.textContent = fmtNumber((Number(stat.dataset.raw) || 0) + 1);
    stat.dataset.raw = String((Number(stat.dataset.raw) || 0) + 1);
  });
}

function resetFilters() {
  state.q = '';
  state.subject = '';
  state.semester = '';
  $('search').value = '';
  $('semester').value = '';
  renderChips();
  loadNotes();
}

/* ---------------------------------- data --------------------------------- */

async function loadNotes() {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.subject) params.set('subject', state.subject);
  if (state.semester) params.set('semester', state.semester);
  params.set('sort', state.sort);

  grid.setAttribute('aria-busy', 'true');
  try {
    const data = await api(`/api/notes?${params.toString()}`);
    state.notes = data.notes || [];
    renderNotes();
  } catch (error) {
    toast(error.message || 'Could not load notes.', 'error');
    showEmpty('Could not load notes', error.message || 'Please refresh and try again.');
  } finally {
    grid.setAttribute('aria-busy', 'false');
  }
}

/* -------------------------------- rendering ------------------------------ */

function renderSkeletons() {
  grid.replaceChildren();
  for (let index = 0; index < 6; index += 1) {
    const skeleton = document.createElement('div');
    skeleton.className = 'skeleton-card';
    grid.append(skeleton);
  }
}

function renderStats(stats) {
  $('statNotes').textContent = fmtNumber(stats.notes);
  $('statDownloads').textContent = fmtNumber(stats.downloads);
  $('statDownloads').dataset.raw = String(stats.downloads || 0);
  $('statSubjects').textContent = fmtNumber(stats.subjects);
  $('statNotesLabel').textContent = Number(stats.notes) === 1 ? 'note' : 'notes';
  $('statDownloadsLabel').textContent = Number(stats.downloads) === 1 ? 'download' : 'downloads';
  $('statSubjectsLabel').textContent = Number(stats.subjects) === 1 ? 'subject' : 'subjects';
}

function updateStats(stats) {
  $('statNotes').textContent = fmtNumber(stats.notes || 0);
  $('statDownloads').textContent = fmtNumber(stats.downloads || 0);
  $('statDownloads').dataset.raw = String(stats.downloads || 0);
}

function renderChips() {
  const host = $('chips');
  host.replaceChildren();

  const all = document.createElement('button');
  all.type = 'button';
  all.className = 'chip';
  all.dataset.subject = '';
  all.setAttribute('aria-pressed', String(state.subject === ''));
  all.textContent = 'All notes';
  const allCount = document.createElement('span');
  allCount.className = 'n';
  allCount.textContent = String(state.totalNotes || state.notes.length || '');
  if (state.totalNotes) all.append(allCount);
  host.append(all);

  for (const subject of state.subjects) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.subject = subject.name;
    chip.setAttribute('aria-pressed', String(state.subject === subject.name));
    chip.append(document.createTextNode(subject.name));

    const count = document.createElement('span');
    count.className = 'n';
    count.textContent = String(subject.count);
    chip.append(count);
    host.append(chip);
  }
}

function fillSemesters() {
  const select = $('semester');
  select.replaceChildren(new Option('All semesters', ''));
  for (const semester of state.semesters) {
    select.append(new Option(`${semester.name} (${semester.count})`, semester.name));
  }
  select.value = state.semester;
}

function renderNotes() {
  grid.replaceChildren();

  if (!state.notes.length) {
    showEmpty(
      state.q || state.subject || state.semester ? 'No matching notes' : 'Nothing here yet',
      state.q || state.subject || state.semester
        ? 'Try a different search, subject or semester — or clear the filters.'
        : 'The shelf is empty for now — check back soon for fresh notes.',
      Boolean(state.q || state.subject || state.semester),
    );
    $('resultCount').textContent = '0 notes';
    return;
  }

  emptyBox.hidden = true;
  const fragment = document.createDocumentFragment();
  state.notes.forEach((note, index) => fragment.append(makeCard(note, index)));
  grid.append(fragment);

  $('resultCount').textContent = `${state.notes.length} ${state.notes.length === 1 ? 'note' : 'notes'}`;
}

function showEmpty(title, text, withClear = false) {
  grid.replaceChildren();
  $('emptyTitle').textContent = title;
  $('emptyText').textContent = text;
  $('clearFilters').hidden = !withClear;
  emptyBox.hidden = false;
  $('resultCount').textContent = '0 notes';
}

function makeCard(note, index) {
  const card = document.createElement('article');
  card.className = 'card glass';
  card.dataset.kind = note.kind;
  card.dataset.id = note.id;
  card.style.setProperty('--i', String(Math.min(index, 8)));

  const top = div('card-top');
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = note.kind;
  const size = span('size', fmtBytes(note.size));
  top.append(badge, size);

  const title = document.createElement('h3');
  title.textContent = note.title;

  const parts = [top, title];

  if (note.description) {
    const description = document.createElement('p');
    description.className = 'desc';
    description.textContent = note.description;
    parts.push(description);
  }

  const meta = div('meta');
  if (note.subject) meta.append(metaItem('book', note.subject));
  if (note.semester) meta.append(metaItem('clock', note.semester));
  if (note.pages) meta.append(metaItem('file', `${note.pages} pages`));
  meta.append(metaItem('clock', fmtDate(note.createdAt)));
  parts.push(meta);

  const foot = div('card-foot');
  const downloads = span('downloads');
  downloads.append(icon('download', 14));
  const count = document.createElement('span');
  count.className = 'n';
  count.textContent = fmtNumber(note.downloads);
  downloads.append(count);
  downloads.setAttribute('title', `${fmtNumber(note.downloads)} downloads`);

  const link = document.createElement('a');
  link.className = 'btn btn-primary btn-sm download-link';
  link.href = `/api/notes/${encodeURIComponent(note.id)}/download`;
  link.setAttribute('download', note.originalName || '');
  link.setAttribute('aria-label', `Download ${note.title}`);
  link.append(icon('download', 14), document.createTextNode('Download'));

  foot.append(downloads, link);
  parts.push(foot);

  card.append(...parts);
  return card;
}

function metaItem(iconName, text) {
  const item = document.createElement('span');
  item.append(icon(iconName, 12), document.createTextNode(text));
  return item;
}

/* --------------------------------- helpers -------------------------------- */

function div(className) {
  const node = document.createElement('div');
  node.className = className;
  return node;
}

function span(className, text) {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}
