import { api, toast, fmtBytes, fmtDate, fmtNumber, icon } from './common.js';

const $ = (id) => document.getElementById(id);

const state = {
  owner: null,
  notes: [],
  maxMb: 100,
  queue: [],
  uploading: false,
  editingId: null,
  deletingId: null,
  filter: '',
};

const ALLOWED = new Set([
  '.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx',
  '.txt', '.md', '.csv', '.zip', '.jpg', '.jpeg', '.png', '.webp',
]);

const rowsHost = $('rows');
const queueHost = $('queue');
const dropzone = $('dropzone');
const fileInput = $('fileInput');
const uploadBtn = $('uploadBtn');
const editDialog = $('editDialog');
const deleteDialog = $('deleteDialog');

const uid = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);

boot();

async function boot() {
  $('year').textContent = String(new Date().getFullYear());

  try {
    const { owner } = await api('/api/auth/me');
    if (!owner) {
      location.replace('/login');
      return;
    }
    state.owner = owner;
    $('ownerEmail').textContent = owner.email;
  } catch {
    location.replace('/login');
    return;
  }

  bind();
  await refresh();
}

async function refresh() {
  await Promise.allSettled([loadMeta(), loadNotes(), loadStats()]);
}

/* ---------------------------------- data --------------------------------- */

async function loadMeta() {
  try {
    const meta = await api('/api/notes/meta');
    state.maxMb = Number(meta.maxUploadMb) || 100;
    fillDatalist('subjectList', (meta.subjects || []).map((s) => s.name));
    fillDatalist('semesterList', (meta.semesters || []).map((s) => s.name));
    $('dropHint').textContent = `PDF, Word, PowerPoint, Excel, text, ZIP and images · up to ${state.maxMb} MB each`;
    $('uploadNote').textContent = `Max ${state.maxMb} MB per file. Only you can upload.`;
  } catch (error) {
    handleError(error, 'Could not load subjects.');
  }
}

async function loadNotes() {
  try {
    const data = await api('/api/notes?sort=newest');
    state.notes = data.notes || [];
    renderRows();
  } catch (error) {
    handleError(error, 'Could not load notes.');
  }
}

async function loadStats() {
  try {
    const stats = await api('/api/stats');
    $('statNotes').textContent = fmtNumber(stats.notes);
    $('statDownloads').textContent = fmtNumber(stats.downloads);
    $('statStorage').textContent = fmtBytes(stats.bytes);
  } catch (error) {
    handleError(error, 'Could not load totals.');
  }
}

/* --------------------------------- events -------------------------------- */

function bind() {
  $('logout').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    location.replace('/');
  });

  fileInput.addEventListener('change', () => {
    addFiles(fileInput.files);
    fileInput.value = '';
  });

  let dragDepth = 0;
  dropzone.addEventListener('dragenter', (event) => {
    event.preventDefault();
    dragDepth += 1;
    dropzone.classList.add('dragging');
  });
  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('dragging');
  });
  dropzone.addEventListener('dragleave', (event) => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropzone.classList.remove('dragging');
  });
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    dropzone.classList.remove('dragging');
    addFiles(event.dataTransfer?.files);
  });
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => event.preventDefault());

  queueHost.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-remove]');
    if (!button) return;
    const item = state.queue.find((entry) => entry.key === button.dataset.remove);
    if (item?.status === 'uploading') return;
    state.queue = state.queue.filter((entry) => entry.key !== button.dataset.remove);
    renderQueue();
  });

  uploadBtn.addEventListener('click', uploadAll);

  rowsHost.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const note = state.notes.find((item) => item.id === button.dataset.id);
    if (!note) return;
    if (button.dataset.action === 'edit') openEdit(note);
    if (button.dataset.action === 'delete') openDelete(note);
  });

  $('adminSearch').addEventListener('input', (event) => {
    state.filter = event.target.value.trim().toLowerCase();
    renderRows();
  });

  $('editForm').addEventListener('submit', saveEdit);
  $('confirmDelete').addEventListener('click', deleteNote);
  $('pwForm').addEventListener('submit', changePassword);

  document.querySelectorAll('[data-close]').forEach((button) => {
    button.addEventListener('click', () => $(button.dataset.close)?.close());
  });

  document.querySelectorAll('dialog.modal').forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  });
}

/* -------------------------------- rendering ------------------------------ */

function renderRows() {
  rowsHost.replaceChildren();

  const query = state.filter;
  const filtered = !query
    ? state.notes
    : state.notes.filter((note) =>
        [note.title, note.subject, note.description, note.originalName, note.semester]
          .join(' ')
          .toLowerCase()
          .includes(query),
      );

  $('notesCount').textContent = state.notes.length ? `· ${state.notes.length}` : '';

  if (!state.notes.length) {
    $('adminEmpty').hidden = false;
    $('adminEmpty').querySelector('h3').textContent = 'No notes yet';
    $('adminEmpty').querySelector('p').textContent =
      'Upload your first file above and it will appear here and on the public library.';
    return;
  }

  if (!filtered.length) {
    $('adminEmpty').hidden = false;
    $('adminEmpty').querySelector('h3').textContent = 'Nothing matches that filter';
    $('adminEmpty').querySelector('p').textContent = 'Try a different word, or clear the filter.';
    return;
  }

  $('adminEmpty').hidden = true;

  const head = div('row head');
  const columns = [
    { label: 'Title' },
    { label: 'Subject', cls: 'col-subject' },
    { label: 'Type', cls: 'col-kind' },
    { label: 'Size', cls: 'col-size' },
    { label: 'Downloads', cls: 'col-down' },
    { label: 'Uploaded', cls: 'col-date' },
    { label: '' },
  ];
  for (const column of columns) head.append(span(column.cls || '', column.label));
  rowsHost.append(head);

  for (const note of filtered) {
    rowsHost.append(makeRow(note));
  }
}

function makeRow(note) {
  const row = div('row');
  row.dataset.id = note.id;

  const title = div('r-title');
  const name = document.createElement('b');
  name.textContent = note.title;
  const file = document.createElement('small');
  file.textContent = note.originalName;
  title.append(name, file);

  const subject = span('r-muted col-subject', note.subject || '—');

  const kind = div('col-kind');
  const pill = span('file-pill', note.kind);
  kind.append(pill);

  const size = span('r-num col-size', fmtBytes(note.size));
  const downloads = span('r-num col-down', fmtNumber(note.downloads));
  const date = span('r-muted col-date', fmtDate(note.createdAt));

  const actions = div('r-actions');
  const editButton = actionButton('edit', 'Edit note', icon('edit', 14));
  const deleteButton = actionButton('delete', 'Delete note', icon('trash', 14), 'danger');
  editButton.dataset.id = note.id;
  deleteButton.dataset.id = note.id;
  actions.append(editButton, deleteButton);

  const extra = div('r-extra');
  extra.append(
    span('', `${note.kind} · ${fmtBytes(note.size)}`),
    span('', `${fmtNumber(note.downloads)} downloads`),
    span('', fmtDate(note.createdAt)),
  );

  row.append(title, subject, kind, size, downloads, date, actions, extra);
  return row;
}

function actionButton(action, label, iconNode, extraClass = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `icon-btn ${extraClass}`.trim();
  button.dataset.action = action;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(iconNode);
  return button;
}

/* -------------------------------- edit/delete ---------------------------- */

function openEdit(note) {
  state.editingId = note.id;
  $('editFile').textContent = `${note.originalName} · ${fmtBytes(note.size)} · ${fmtNumber(note.downloads)} downloads`;
  $('editTitle').value = note.title;
  $('editSubject').value = note.subject || '';
  $('editSemester').value = note.semester || '';
  $('editPages').value = note.pages || '';
  $('editDesc').value = note.description || '';
  $('editError').classList.remove('show');
  editDialog.showModal();
  $('editTitle').focus();
  $('editTitle').select();
}

async function saveEdit(event) {
  event.preventDefault();
  if (!state.editingId) return;

  const button = $('editSave');
  const errorBox = $('editError');
  errorBox.classList.remove('show');
  button.disabled = true;
  button.textContent = 'Saving…';

  const pagesRaw = $('editPages').value.trim();

  try {
    const { note } = await api(`/api/notes/${encodeURIComponent(state.editingId)}`, {
      method: 'PATCH',
      body: {
        title: $('editTitle').value.trim(),
        subject: $('editSubject').value.trim(),
        semester: $('editSemester').value.trim(),
        description: $('editDesc').value.trim(),
        pages: pagesRaw ? Number(pagesRaw) : null,
      },
    });
    state.notes = state.notes.map((item) => (item.id === note.id ? note : item));
    renderRows();
    editDialog.close();
    toast('Note updated.', 'success');
  } catch (error) {
    if (error.status === 401) return redirectToLogin();
    errorBox.textContent = error.message;
    errorBox.classList.add('show');
  } finally {
    button.disabled = false;
    button.textContent = 'Save changes';
  }
}

function openDelete(note) {
  state.deletingId = note.id;
  $('deleteName').textContent = `${note.title} · ${note.originalName}`;
  deleteDialog.showModal();
}

async function deleteNote() {
  if (!state.deletingId) return;
  const button = $('confirmDelete');
  button.disabled = true;
  button.textContent = 'Deleting…';

  try {
    await api(`/api/notes/${encodeURIComponent(state.deletingId)}`, { method: 'DELETE' });
    state.notes = state.notes.filter((item) => item.id !== state.deletingId);
    state.deletingId = null;
    deleteDialog.close();
    renderRows();
    await Promise.allSettled([loadStats(), loadMeta()]);
    toast('Note deleted.', 'success');
  } catch (error) {
    if (error.status === 401) return redirectToLogin();
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'Delete permanently';
  }
}

/* ---------------------------------- upload ------------------------------- */

function addFiles(fileList) {
  if (!fileList || !fileList.length) return;

  for (const file of Array.from(fileList)) {
    const ext = extensionOf(file.name);
    if (!ALLOWED.has(ext)) {
      toast(`${file.name}: ${ext || 'that file type'} is not supported.`, 'error');
      continue;
    }
    if (file.size > state.maxMb * 1024 * 1024) {
      toast(`${file.name} is larger than ${state.maxMb} MB.`, 'error');
      continue;
    }
    const duplicate = state.queue.some(
      (item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified,
    );
    if (duplicate) continue;

    state.queue.push({
      key: uid(),
      file,
      title: titleFrom(file.name),
      progress: 0,
      status: 'ready',
      error: '',
    });
  }

  renderQueue();
}

function renderQueue() {
  queueHost.replaceChildren();

  for (const item of state.queue) {
    const row = div('queue-item');
    row.dataset.key = item.key;

    const top = div('q-top');
    const fileBox = div('q-file');
    const name = span('q-name', item.file.name);
    const sub = span('q-sub', `${fmtBytes(item.file.size)} · ${extensionOf(item.file.name).slice(1).toUpperCase()}`);
    fileBox.append(name, sub);

    const status = span('q-status', statusText(item));
    if (item.status === 'done') status.classList.add('ok');
    if (item.status === 'error') {
      status.classList.add('err');
      status.title = item.error || '';
      status.textContent = 'Failed — remove or retry';
    }

    top.append(fileBox, status);

    if (item.status !== 'uploading' && item.status !== 'done') {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-btn';
      remove.dataset.remove = item.key;
      remove.setAttribute('aria-label', `Remove ${item.file.name}`);
      remove.append(icon('close', 14));
      top.append(remove);
    }

    const titleInput = document.createElement('input');
    titleInput.className = 'input q-title';
    titleInput.value = item.title;
    titleInput.maxLength = 140;
    titleInput.placeholder = 'Title for this note';
    titleInput.disabled = item.status === 'uploading' || item.status === 'done';
    titleInput.addEventListener('input', () => {
      item.title = titleInput.value;
    });

    const progress = div('progress');
    const bar = document.createElement('i');
    bar.style.width = `${item.progress || 0}%`;
    progress.append(bar);

    row.append(top, titleInput, progress);
    queueHost.append(row);
  }

  updateUploadButton();
}

function statusText(item) {
  if (item.status === 'uploading') return `Uploading… ${item.progress || 0}%`;
  if (item.status === 'done') return 'Uploaded';
  if (item.status === 'error') return 'Failed';
  return 'Ready';
}

function updateUploadButton() {
  const pending = state.queue.filter((item) => item.status !== 'done' && item.status !== 'uploading').length;
  uploadBtn.disabled = state.uploading || pending === 0;
  uploadBtn.textContent = state.uploading
    ? 'Uploading…'
    : `Upload ${pending} ${pending === 1 ? 'file' : 'files'}`;
}

async function uploadAll() {
  if (state.uploading) return;
  const pending = state.queue.filter((item) => item.status !== 'done' && item.status !== 'uploading');
  if (!pending.length) return;

  const meta = {
    subject: $('subjectInput').value.trim(),
    semester: $('semesterInput').value.trim(),
    description: $('descInput').value.trim(),
  };

  state.uploading = true;
  renderQueue();

  for (const item of pending) {
    item.status = 'uploading';
    item.progress = 0;
    item.error = '';
    renderQueue();

    try {
      const note = await uploadOne(item, meta);
      item.status = 'done';
      item.progress = 100;
      state.notes.unshift(note);
      renderRows();
      renderQueue();
      toast(`“${note.title}” is live.`, 'success');

      setTimeout(() => {
        state.queue = state.queue.filter((entry) => entry.key !== item.key);
        renderQueue();
      }, 1200);
    } catch (error) {
      item.status = 'error';
      item.error = error.message;
      renderQueue();
      toast(`${item.file.name}: ${error.message}`, 'error', 6000);
      if (error.status === 401) {
        state.uploading = false;
        return redirectToLogin();
      }
    }
  }

  state.uploading = false;
  renderQueue();
  await Promise.allSettled([loadStats(), loadNotes(), loadMeta()]);
}

function uploadOne(item, meta) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/notes');
    request.responseType = 'json';

    request.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      item.progress = Math.round((event.loaded / event.total) * 100);
      const row = queueHost.querySelector(`.queue-item[data-key="${item.key}"]`);
      if (!row) return;
      const bar = row.querySelector('.progress > i');
      const status = row.querySelector('.q-status');
      if (bar) bar.style.width = `${item.progress}%`;
      if (status) status.textContent = `Uploading… ${item.progress}%`;
    });

    request.addEventListener('load', () => {
      const data = request.response || {};
      if (request.status >= 200 && request.status < 300 && data.note) {
        resolve(data.note);
      } else {
        const error = new Error(data.error || `Upload failed (${request.status})`);
        error.status = request.status;
        reject(error);
      }
    });

    request.addEventListener('error', () => reject(new Error('Network error — check your connection.')));
    request.addEventListener('abort', () => reject(new Error('Upload cancelled.')));

    const form = new FormData();
    form.append('title', item.title.trim() || titleFrom(item.file.name));
    form.append('subject', meta.subject);
    form.append('semester', meta.semester);
    form.append('description', meta.description);
    form.append('file', item.file, item.file.name);
    request.send(form);
  });
}

/* -------------------------------- security ------------------------------- */

async function changePassword(event) {
  event.preventDefault();
  const button = $('pwBtn');
  const errorBox = $('pwError');
  errorBox.classList.remove('show');
  button.disabled = true;
  button.textContent = 'Updating…';

  try {
    await api('/api/auth/password', {
      method: 'POST',
      body: {
        currentPassword: $('currentPw').value,
        newPassword: $('newPw').value,
      },
    });
    $('pwForm').reset();
    toast('Password updated. Other devices were signed out.', 'success', 5000);
  } catch (error) {
    if (error.status === 401 && /incorrect/i.test(error.message)) {
      errorBox.textContent = error.message;
      errorBox.classList.add('show');
    } else if (error.status === 401) {
      return redirectToLogin();
    } else {
      errorBox.textContent = error.message;
      errorBox.classList.add('show');
    }
  } finally {
    button.disabled = false;
    button.textContent = 'Update password';
  }
}

/* --------------------------------- helpers ------------------------------- */

function handleError(error, fallback) {
  if (error.status === 401) return redirectToLogin();
  toast(error.message || fallback, 'error');
}

function redirectToLogin() {
  location.replace('/login');
}

function fillDatalist(id, values) {
  const list = $(id);
  if (!list) return;
  list.replaceChildren();
  for (const value of values) {
    if (!value) continue;
    const option = document.createElement('option');
    option.value = value;
    list.append(option);
  }
}

function extensionOf(name) {
  const match = /\.[^.]+$/.exec(String(name || ''));
  return match ? match[0].toLowerCase() : '';
}

function titleFrom(name) {
  return String(name || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

function div(className) {
  const node = document.createElement('div');
  node.className = className;
  return node;
}

function span(className, text) {
  const node = document.createElement('span');
  if (className) node.className = className;
  node.textContent = text;
  return node;
}
