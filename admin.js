const LOGIN = 'darya.art';
const PASSWORD_HASH = 'f35c73a0f0336e44429c33b2451f30100e3427dd5b4cc588178b23e8a2485ad7';
const SESSION_KEY = 'daria-admin-preview';

const loginView = document.querySelector('#login-view');
const dashboard = document.querySelector('#dashboard');
const logout = document.querySelector('#logout');
const editor = document.querySelector('#editor');
const artworkForm = document.querySelector('#artwork-form');
const artworkPreview = document.querySelector('#crop-preview');
const artworkPreviewImage = artworkPreview.querySelector('img');
let database;
const maxArtworkPhotos = 8;
const maxPhotoBytes = 280 * 1024;
let artworkPhotos = [];
let photoUrls = [];
let editingArtworkId = null;
let editingArtworkRecord = null;
let libraryPhotoUrls = [];
let sharedState;
let publishSelection = null;

function artworkImages(row) {
  const isPhoto = blob => blob instanceof Blob && blob.size > 0;
  const photos = Array.isArray(row.images) ? row.images.filter(isPhoto) : [];
  if (!photos.length && isPhoto(row.cover)) photos.push(row.cover);
  return photos;
}

function builtInPhoto(row) {
  return artworkMarkup[row?.sourcePage] && row.builtInPhoto ? row.builtInPhoto : '';
}

async function sha256(value) {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function setAuthenticated(authenticated) {
  document.body.classList.toggle('is-authenticated', authenticated);
  loginView.hidden = authenticated;
  dashboard.hidden = !authenticated;
  logout.hidden = !authenticated;
  if (authenticated) initializeEditor().catch(() => markDraftChanged('Не удалось открыть каталог. Перезагрузите страницу.'));
  else document.querySelector('#admin-site-preview').removeAttribute('src');
}

document.querySelector('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const message = document.querySelector('#login-message');
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    if (sharedCatalog) await sharedCatalog.login(form.elements.login.value.trim(), form.elements.password.value, form.elements.remember.checked);
    else {
      const valid = form.elements.login.value.trim().toLowerCase() === LOGIN
        && await sha256(form.elements.password.value) === PASSWORD_HASH;
      if (!valid) throw Object.assign(new Error('Invalid login'), { status: 401 });
      sessionStorage.setItem(SESSION_KEY, '1');
      if (form.elements.remember.checked) localStorage.setItem(SESSION_KEY, '1');
    }
    form.reset();
    message.textContent = '';
    setAuthenticated(true);
  } catch (error) {
    message.textContent = [400, 401, 403].includes(error.status) ? 'Проверьте данные для входа и доступ к редактору.' : 'Не удалось войти. Попробуйте ещё раз.';
  } finally {
    if (submit) submit.disabled = false;
  }
});

logout.addEventListener('click', () => {
  sharedCatalog?.logout().catch(() => {});
  sessionStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(SESSION_KEY);
  setAuthenticated(false);
});

function openDatabase() {
  if (database) return Promise.resolve(database);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('daria-portfolio', 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('artworks')) db.createObjectStore('artworks', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'key' });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { database = request.result; resolve(database); };
  });
}

function storeRequest(store, mode, action, value) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, mode);
    const request = transaction.objectStore(store)[action](value);
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

const getDrafts = () => storeRequest('artworks', 'readonly', 'getAll');
async function getAllWorks() {
  const local = await getDrafts();
  const records = new Map(Object.entries(sharedState?.content.works || {}).map(([id, row]) => [id, { ...row, id, published: true }]));
  for (const row of local) records.set(row.id, row);
  return [...records.values()];
}
const addWork = (work) => storeRequest('artworks', 'readwrite', 'add', work);
const updateWork = (work) => storeRequest('artworks', 'readwrite', 'put', work);

function markDraftChanged(message = 'Сохранено в этом браузере.') {
  const status = document.querySelector('#draft-status');
  status.textContent = message;
  status.classList.add('status-toast');
  clearTimeout(markDraftChanged.timeout);
  markDraftChanged.timeout = setTimeout(() => status.classList.remove('status-toast'), 4500);
}

async function previewBlob(file) {
  const url = URL.createObjectURL(file);
  try {
    const photo = new Image();
    photo.src = url;
    await photo.decode();
    let scale = Math.min(1, 1600 / Math.max(photo.naturalWidth, photo.naturalHeight));
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    for (let attempt = 0; attempt < 6; attempt++) {
      canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(photo, 0, 0, canvas.width, canvas.height);
      for (const quality of [.86, .78, .7]) {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
        if (blob?.type === 'image/webp' && blob.size <= maxPhotoBytes) return blob;
        if (!blob || blob.type !== 'image/webp') {
          const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
          if (jpeg?.size <= maxPhotoBytes) return jpeg;
        }
      }
      scale *= .8;
    }
    throw new Error('Photo exceeds byte limit');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function renderLibrary() {
  const records = await getAllWorks();
  renderBuiltInWorks(records);
  renderChanges(records);
  const rows = records.filter(row => !row.removed).sort((a, b) => (b.createdAt || b.updatedAt || Number(b.id) || 0) - (a.createdAt || a.updatedAt || Number(a.id) || 0));
  const list = document.querySelector('#work-list');
  const soldList = document.querySelector('#sold-work-list');
  libraryPhotoUrls.forEach(url => URL.revokeObjectURL(url));
  libraryPhotoUrls = [];
  const cards = rows.map((row) => {
    const article = document.createElement('article');
    article.className = 'admin-work';
    const image = document.createElement('img');
    const photos = artworkImages(row);
    if (photos.length) {
      image.src = URL.createObjectURL(photos[0]);
      libraryPhotoUrls.push(image.src);
    } else if (builtInPhoto(row)) image.src = builtInPhoto(row);
    else if (sharedCatalog && row.photos?.length) image.src = sharedCatalog.photoURL(row.photos[0]);
    image.alt = row.title;
    const copy = document.createElement('div');
    copy.className = 'admin-work-copy';
    const text = document.createElement('div');
    const title = document.createElement('h3');
    title.textContent = row.title;
    const meta = document.createElement('p');
    const needsPublish = Boolean(sharedCatalog && typeof row.id === 'number') || row.pending || row.published === false;
    const publication = needsPublish ? 'К публикации' : sharedCatalog ? 'Опубликована' : 'Видна в этом браузере';
    meta.textContent = [row.size, row.price ? `${row.price} ₽` : '', photos.length || row.photos?.length ? publication : 'Добавьте фото'].filter(Boolean).join(' · ');
    const actions = document.createElement('div');
    actions.className = 'admin-work-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'edit-work';
    edit.textContent = 'Изменить';
    edit.onclick = async () => {
      edit.disabled = true;
      try { await openArtworkEditor(row); }
      catch { markDraftChanged('Не удалось загрузить фотографии. Попробуйте ещё раз.'); }
      finally { edit.disabled = false; }
    };
    const coverButton = document.createElement('button');
    coverButton.type = 'button';
    coverButton.className = 'editor-art-cover';
    coverButton.setAttribute('aria-label', `Изменить ${row.title}`);
    coverButton.onclick = () => edit.click();
    coverButton.append(image);
    const markSold = document.createElement('button');
    markSold.type = 'button';
    markSold.textContent = row.status === 'Продана' ? 'Вернуть в наличие' : 'Отметить проданной';
    markSold.onclick = async () => {
      try {
        await updateWork({ ...row, status: row.status === 'Продана' ? 'В наличии' : 'Продана',
          pending: true, updatedAt: Date.now(), live: row.pending ? row.live : (row.published !== false ? row : null) });
        await renderLibrary();
        markDraftChanged('Статус сохранён в черновике.');
      } catch {
        markDraftChanged('Не удалось изменить статус.');
      }
    };
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'delete-work';
    remove.textContent = 'Удалить';
    remove.addEventListener('click', async () => {
      if (!confirm(`Удалить «${row.title}»?`)) return;
      try {
        await updateWork({ ...row, removed: true, pending: true, updatedAt: Date.now(), live: row.pending ? row.live : (row.published !== false ? row : null) });
        markDraftChanged('Удаление сохранено в черновике.');
        await renderLibrary();
      } catch {
        markDraftChanged('Удалить картину не удалось.');
      }
    });
    text.append(title, meta);
    actions.append(edit, markSold, remove);
    if (needsPublish) {
      const publish = document.createElement('button');
      publish.type = 'button';
      publish.textContent = 'Опубликовать';
      publish.onclick = () => openPublish(row.id, row.title);
      actions.prepend(publish);
    }
    copy.append(text, actions);
    article.append(coverButton, copy);
    return article;
  });
  list.replaceChildren(...cards.filter((_, index) => !['Продана', 'Портреты'].includes(rows[index].status)));
  const portraitList = document.querySelector('#portrait-work-list');
  portraitList.replaceChildren(...cards.filter((_, index) => rows[index].status === 'Портреты'));
  document.querySelector('#empty-portraits').hidden = portraitList.childElementCount > 0;
  document.querySelector('#empty-added').hidden = list.childElementCount > 0;
  soldList.replaceChildren(...cards.filter((_, index) => rows[index].status === 'Продана'));
  document.querySelector('#empty-sold').hidden = soldList.childElementCount > 0;
  renderTrash(records);
  updateCatalogLimits();
}

const editorLimits = [
  { button: '#more-portraits', cards: '#portrait-work-list > *', initial: 8, limit: 8, showAll: true },
  { button: '#more-portfolio', cards: '#work-list > *, #built-in-list > *', initial: 8, limit: 8 },
  { button: '#more-sold', cards: '#sold-work-list > *', initial: 8, limit: 8, showAll: true }
];
function updateCatalogLimits() {
  for (const section of editorLimits) {
    const cards = [...document.querySelectorAll(section.cards)];
    const button = document.querySelector(section.button);
    cards.forEach((card, index) => { card.hidden = index >= section.limit; });
    button.hidden = cards.length <= section.initial;
    button.textContent = cards.length > section.limit ? 'Развернуть' : 'Свернуть';
  }
}
for (const section of editorLimits) {
  document.querySelector(section.button).onclick = () => {
    section.limit = document.querySelectorAll(section.cards).length > section.limit ? (section.showAll ? Infinity : section.limit + 2) : section.initial;
    updateCatalogLimits();
  };
}

function renderTrash(records) {
  const list = document.querySelector('#trash-list');
  const removed = records.filter(row => row.removed);
  const replaced = new Set(records.map(row => row.sourcePage));
  const hidden = [...hiddenDraft].filter(file => !replaced.has(file) && artworkMarkup[file]);
  const items = [
    ...removed.map(row => ({ title: row.title || row.sourcePage || 'Картина', restore: async () => {
      await updateWork({ ...row, removed: false, pending: true, updatedAt: Date.now() });
      if (row.sourcePage) hiddenDraft.delete(row.sourcePage);
    } })),
    ...hidden.map(file => ({ title: new DOMParser().parseFromString(artworkMarkup[file], 'text/html').querySelector('h1').textContent,
      restore: () => hiddenDraft.delete(file) }))
  ];
  list.replaceChildren(...items.map(item => {
    const article = document.createElement('article');
    article.className = 'built-in-row';
    const label = document.createElement('strong');
    label.textContent = item.title;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Восстановить';
    button.onclick = async () => {
      try { await item.restore(); await renderLibrary(); markDraftChanged('Картина восстановлена в редакторе.'); }
      catch { markDraftChanged('Не удалось восстановить картину.'); }
    };
    article.append(label, button);
    return article;
  }));
  document.querySelector('#editor-trash summary').textContent = `Корзина (${items.length})`;
}

function statusLabel(status) {
  return ['Продана', 'В наличии', 'Портреты'].includes(status) ? status : 'В портфолио';
}

async function openArtworkEditor(row = null) {
  let photos = row ? artworkImages(row) : [];
  if (!photos.length && row?.photos?.length) {
    photos = await Promise.all(row.photos.map(async path => {
      const response = await fetch(sharedCatalog.photoURL(path));
      if (!response.ok) throw new Error('Photo unavailable');
      return response.blob();
    }));
  }
  editingArtworkId = row?.id || null;
  editingArtworkRecord = row;
  artworkForm.reset();
  artworkForm.elements.year.value = row?.year || '2026';
  artworkForm.elements.title.value = row?.title || '';
  artworkForm.elements.status.value = statusLabel(row?.status);
  artworkForm.elements.materials.value = row?.materials || '';
  artworkForm.elements.description.value = row?.description || '';
  setDescriptionVisible(Boolean(artworkForm.elements.description.value.trim()));
  artworkForm.elements.size.value = row?.size || '';
  artworkForm.elements.price.value = row?.price || '';
  artworkPhotos = photos.map(blob => ({ blob, stored: true }));
  document.querySelector('#save-message').textContent = '';
  renderArtworkPhotos();
  editor.showModal();
}

const addDescription = document.querySelector('#add-description');
function setDescriptionVisible(visible) {
  document.querySelector('#artwork-description-field').hidden = !visible;
  addDescription.setAttribute('aria-expanded', String(visible));
  addDescription.hidden = visible;
}
addDescription.addEventListener('click', () => {
  setDescriptionVisible(true);
  artworkForm.elements.description.focus();
});

document.querySelector('#new-work').addEventListener('click', () => openArtworkEditor());
document.querySelector('#new-portrait').addEventListener('click', () => openArtworkEditor({ status: 'Портреты' }));
document.querySelector('#new-sold-work').addEventListener('click', () => openArtworkEditor({ status: 'Продана' }));
document.querySelector('#close-editor').addEventListener('click', () => editor.close());
editor.addEventListener('click', (event) => { if (event.target === editor) editor.close(); });

function clearPhotoUrls() {
  photoUrls.forEach(url => URL.revokeObjectURL(url));
  photoUrls = [];
}

function renderArtworkPhotos() {
  clearPhotoUrls();
  photoUrls = artworkPhotos.map(({ blob }) => URL.createObjectURL(blob));
  const preview = photoUrls[0] || builtInPhoto(editingArtworkRecord);
  artworkPreviewImage.style.display = preview ? 'block' : 'none';
  if (preview) artworkPreviewImage.src = preview;
  else artworkPreviewImage.removeAttribute('src');
  artworkPreview.querySelector('span').hidden = Boolean(preview);
  document.querySelector('#photo-count').textContent = `Фото: ${photoUrls.length} из ${maxArtworkPhotos}`;
  document.querySelector('#selected-photos').replaceChildren(...(photoUrls.length ? photoUrls : preview ? [preview] : []).map((url, index) => {
    const item = document.createElement('li');
    const thumb = document.createElement('img');
    thumb.src = url;
    thumb.alt = '';
    const label = document.createElement('span');
    label.textContent = index === 0 ? 'Обложка' : `Фото ${index + 1}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Убрать';
    remove.setAttribute('aria-label', `Убрать фото ${index + 1}`);
    remove.onclick = () => {
      if (artworkPhotos.length) artworkPhotos.splice(index, 1);
      else editingArtworkRecord = { ...editingArtworkRecord, builtInPhoto: '' };
      renderArtworkPhotos();
    };
    item.append(thumb, label);
    if (index > 0) {
      const cover = document.createElement('button');
      cover.type = 'button';
      cover.textContent = 'На обложку';
      cover.onclick = () => {
        artworkPhotos.unshift(...artworkPhotos.splice(index, 1));
        renderArtworkPhotos();
      };
      item.append(cover);
    }
    item.append(remove);
    return item;
  }));
}

editor.addEventListener('close', clearPhotoUrls);
document.querySelector('#artwork-images').addEventListener('change', event => {
  const files = [...event.target.files];
  const room = Math.max(0, maxArtworkPhotos - artworkPhotos.length);
  artworkPhotos.push(...files.slice(0, room).map(blob => ({ blob, stored: false })));
  event.target.value = '';
  document.querySelector('#save-message').textContent = files.length > room
    ? 'Можно добавить до восьми фото. Уберите лишние из списка.' : '';
  renderArtworkPhotos();
});

artworkForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = document.querySelector('#save-message');
  if (!artworkPhotos.length && !builtInPhoto(editingArtworkRecord)) {
    message.textContent = 'Выберите хотя бы одно фото картины.';
    return;
  }
  const photosToSave = [...artworkPhotos];
  const save = event.submitter;
  save.disabled = true;
  message.textContent = 'Сохраняем…';
  try {
    const images = [];
    for (const photo of photosToSave) {
      images.push(photo.stored && photo.blob.size <= maxPhotoBytes ? photo.blob : await previewBlob(photo.blob));
    }
    const cover = images[0];
    const work = {
      ...(editingArtworkRecord || {}),
      title: artworkForm.elements.title.value.trim(),
      year: artworkForm.elements.year.value.trim() || '2026',
      status: artworkForm.elements.status.value,
      materials: artworkForm.elements.materials.value.trim(),
      description: artworkForm.elements.description.value.trim(),
      size: artworkForm.elements.size.value.trim(),
      price: artworkForm.elements.price.value.trim(),
      crop: null, cover, images, published: false, pending: true,
      live: editingArtworkRecord?.pending ? editingArtworkRecord.live : (editingArtworkRecord?.published !== false ? editingArtworkRecord : null),
      updatedAt: Date.now()
    };
    const id = editingArtworkId ? await updateWork({ ...work, id: editingArtworkId }) : await addWork(work);
    editor.close();
    message.textContent = '';
    openPublish(id, work.title);
    if (work.status === 'Продана') document.querySelector('#jump-to-sold').hidden = false;
    await renderLibrary();
  } catch (error) {
    message.textContent = error?.name === 'QuotaExceededError' ? 'В браузере недостаточно места для этих файлов.' : 'Не удалось открыть фото. Попробуйте выбрать файл JPEG или PNG.';
  } finally {
    save.disabled = false;
  }
});

const hiddenDraft = new Set(JSON.parse(localStorage.getItem('daria-hidden-artworks') || '[]'));
async function openBuiltInArtwork(file, records) {
  const rows = records || await getAllWorks();
  const existing = rows.find(row => row.sourcePage === file);
  if (existing?.removed) {
    markDraftChanged('Эта картина удалена. Чтобы добавить её заново, используйте «Добавить картину».');
    return;
  }
  if (existing) return openArtworkEditor(existing);
  if (!file || !artworkMarkup[file]) return;
  const page = new DOMParser().parseFromString(artworkMarkup[file], 'text/html');
  const metadata = page.querySelector('.artwork-page-details > p').textContent.split(',');
  return openArtworkEditor({
    sourcePage: file, published: false,
    title: page.querySelector('h1').textContent.replace(/^Авторская картина /, '').replace(/[«»]/g, ''),
    size: metadata[0].trim(), year: metadata[1]?.trim() || '2026',
    price: page.querySelector('.artwork-price').textContent.replace(/\D/g, ''),
    materials: page.querySelector('.artwork-price + p')?.textContent || '',
    description: [...page.querySelectorAll('.artwork-description p')].map(p => p.textContent.trim()).join('\n\n'),
    builtInPhoto: page.querySelector('img').getAttribute('src')
  });
}

function renderBuiltInWorks(records) {
  const hidden = hiddenDraft;
  const list = document.querySelector('#built-in-list');
  const replaced = new Set(records.map(row => row.sourcePage));
  list.replaceChildren(...Object.entries(artworkMarkup).filter(([file]) => !replaced.has(file) && !hidden.has(file)).map(([file, markup]) => {
    const page = new DOMParser().parseFromString(markup, 'text/html');
    const title = page.querySelector('h1').textContent;
    const row = document.createElement('article');
    row.className = 'admin-work built-in-row';
    const label = document.createElement('strong');
    label.textContent = title;
    const button = document.createElement('button');
    button.textContent = hidden.has(file) ? 'Вернуть' : 'Убрать';
    button.onclick = async () => {
      if (hidden.has(file)) hidden.delete(file);
      else if (confirm(`Убрать ${title} из портфолио?`)) hidden.add(file);
      await renderLibrary();
    };
    const photos = document.createElement('button');
    photos.type = 'button';
    photos.textContent = 'Изменить';
    photos.setAttribute('aria-label', `Изменить картину ${title}`);
    photos.onclick = async () => {
      photos.disabled = true;
      try {
        await openBuiltInArtwork(file);
      } catch {
        markDraftChanged('Не удалось загрузить фото картины. Попробуйте ещё раз.');
      } finally {
        photos.disabled = false;
      }
    };
    const cover = document.createElement('img');
    cover.src = file.replace(/\.html$/, '-preview.webp');
    cover.alt = '';
    cover.loading = 'lazy';
    photos.className = 'editor-art-cover';
    photos.replaceChildren(cover);
    const copy = document.createElement('div');
    copy.className = 'admin-work-copy';
    const details = document.createElement('p');
    details.textContent = [page.querySelector('.artwork-page-details > p')?.textContent, page.querySelector('.artwork-price')?.textContent].filter(Boolean).join(' · ');
    copy.append(label, details, button);
    row.append(photos, copy);
    return row;
  }));
}

const publishDialog = document.querySelector('#publish-confirm');
const publishButton = document.querySelector('#confirm-publish');
const cancelPublish = publishDialog.querySelector('button[type="submit"]');
publishDialog.addEventListener('cancel', event => { if (publishButton.disabled) event.preventDefault(); });
const publishAll = document.querySelector('#publish-local');
function openPublish(id = null, title = '') {
  publishSelection = id;
  document.querySelector('#publish-title').textContent = title ? `Опубликовать «${title.replace(/^«|»$/g, '')}»?` : 'Опубликовать изменения?';
  document.querySelector('#publish-hint').textContent = sharedCatalog
    ? 'После подтверждения изменения и работы, сохранённые только на этом устройстве, появятся на сайте для всех.'
    : 'Общее хранилище ещё не подключено. Изменения будут видны только в этом браузере.';
  publishDialog.showModal();
}
publishAll.onclick = () => openPublish();

async function initializeEditor() {
  await openDatabase();
  if (sharedCatalog) {
    sharedState = await sharedCatalog.read();
    const { hidden } = sharedState.content;
    if (sharedState.revision > 0) hiddenDraft.clear();
    for (const file of hidden) hiddenDraft.add(file);
  }
  await renderLibrary();
}

async function publishSharedChanges(selection) {
  if (!sharedState) throw new Error('Catalog is not ready');
  const rows = (await getDrafts()).filter(row => (!row.removed || row.pending || row.published === false) &&
    (selection === null || row.id === selection || (typeof row.id === 'number' && !row.removed)));
  const content = structuredClone(sharedState.content);
  const hidden = selection === null ? new Set(hiddenDraft) : new Set(content.hidden);
  let device = localStorage.getItem('daria-catalog-migration-device');
  if (!device) {
    device = crypto.randomUUID();
    localStorage.setItem('daria-catalog-migration-device', device);
  }
  const committed = [];
  const missingPhotos = [];
  for (const row of rows) {
    const id = row.sourcePage ? `page-${row.sourcePage}` : typeof row.id === 'number' ? `${device}-${row.id}` : row.id;
    if (row.removed) {
      delete content.works[id];
      if (row.sourcePage) hidden.add(row.sourcePage);
    } else {
      const images = artworkImages(row);
      if (!images.length && builtInPhoto(row)) {
        const response = await fetch(builtInPhoto(row));
        if (!response.ok) throw new Error('Photo unavailable');
        images.push(await response.blob());
      }
      const photos = [];
      if (images.length) {
        for (const photo of images) photos.push(await sharedCatalog.upload(photo.size > maxPhotoBytes ? await previewBlob(photo) : photo));
      } else photos.push(...(row.photos || []));
      if (!photos.length) {
        missingPhotos.push(row.title || 'Без названия');
        continue;
      }
      const { title, year, materials, description, size, price, status, sourcePage, crop } = row;
      content.works[id] = { title, year, materials, description, size, price, status: statusLabel(status), sourcePage, crop,
        createdAt: content.works[id]?.createdAt || row.createdAt || row.updatedAt || Date.now(), photos };
    }
    committed.push(row);
  }
  content.hidden = [...hidden];
  if (committed.length || selection === null) sharedState = await sharedCatalog.save(sharedState.revision, content);
  for (const row of committed) {
    await new Promise((resolve, reject) => {
      const tx = database.transaction('artworks', 'readwrite');
      const store = tx.objectStore('artworks');
      const request = store.get(row.id);
      request.onsuccess = () => {
        if (request.result && request.result.updatedAt === row.updatedAt) {
          if (row.removed) store.put({ ...row, pending: false, published: true, live: null });
          else store.delete(row.id);
        }
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  }
  localStorage.setItem('daria-artwork-revision', crypto.randomUUID());
  return missingPhotos.length
    ? `Нужны фото: ${missingPhotos.join(', ')}.${committed.length || selection === null ? ' Остальные изменения опубликованы.' : ''}`
    : 'Изменения опубликованы для всех.';
}

publishButton.onclick = async () => {
  const selection = publishSelection;
  publishButton.disabled = true;
  cancelPublish.disabled = true;
  try {
    if (sharedCatalog) {
      const result = await publishSharedChanges(selection);
      publishDialog.close();
      markDraftChanged(result);
      await renderLibrary();
      return;
    }
    const published = { available: 0, sold: 0 };
    const missingPhotos = [];
    await new Promise((resolve, reject) => {
      const tx = database.transaction('artworks', 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore('artworks');
      const request = store.getAll();
      request.onsuccess = () => {
        for (const row of request.result) {
          if (selection !== null && row.id !== selection) continue;
          if (row.removed) store.put({ ...row, pending: false, published: true, live: null });
          else if (row.pending || row.published === false) {
            if (!artworkImages(row).length && !builtInPhoto(row)) {
              missingPhotos.push(row.title || 'Без названия');
              continue;
            }
            const { pending, live, removed, ...record } = row;
            store.put({ ...record, published: true });
            published[row.status === 'Продана' ? 'sold' : 'available']++;
          }
        }
      };
    });
    if (selection === null) {
      localStorage.setItem('daria-hidden-artworks', JSON.stringify([...hiddenDraft]));
    }
    localStorage.setItem('daria-artwork-revision', crypto.randomUUID());
    publishDialog.close();
    const result = `Применено в этом браузере. Портфолио — ${published.available}, проданные — ${published.sold}.`;
    markDraftChanged(missingPhotos.length ? `${result} Для этих черновиков нужно добавить фото: ${missingPhotos.join(', ')}.` : result);
    await renderLibrary();
  } catch (error) {
    publishDialog.close();
    markDraftChanged(error.status === 409 ? 'Каталог изменился на другом устройстве. Черновик сохранён. Перезагрузите редактор перед повторной публикацией.'
      : [401, 403].includes(error.status) ? 'Войдите заново, чтобы опубликовать. Черновик сохранён.' : 'Не удалось применить изменения. Черновик сохранён, попробуйте снова.');
  } finally {
    publishButton.disabled = false;
    cancelPublish.disabled = false;
  }
};

function renderChanges(records) {
  const workChanges = records.filter(row => row.pending || row.published === false || (sharedCatalog && typeof row.id === 'number' && !row.removed));
  const changes = workChanges.map(row => {
    const section = row.status === 'Продана' ? 'Проданные картины' : row.status === 'Портреты' ? 'Портреты' : 'Портфолио';
    const label = `${row.title || 'Картина'} · ${section}`;
    if (row.removed) return `${label}: в корзину`;
    const before = row.live;
    if (!before) return `${label}: ${row.sourcePage ? 'Правки карточки' : 'Добавлена картина'}`;
    const fields = { title: 'название', year: 'год', size: 'размер', materials: 'материалы', price: 'цена', description: 'описание', status: 'раздел' };
    const edits = Object.entries(fields).filter(([key]) => (row[key] || '') !== (before[key] || '')).map(([, name]) => name);
    const photos = work => artworkImages(work).length || work.photos?.length || Number(Boolean(builtInPhoto(work)));
    const difference = photos(row) - photos(before);
    if (difference > 0) edits.push(`добавлено фото — ${difference}`);
    if (difference < 0) edits.push(`убрано фото — ${-difference}`);
    return `${label}: ${edits.join(', ') || 'обновлена карточка'}`;
  });
  const previouslyHidden = new Set(sharedState?.content.hidden || JSON.parse(localStorage.getItem('daria-hidden-artworks') || '[]'));
  for (const file of new Set([...previouslyHidden, ...hiddenDraft])) {
    if (previouslyHidden.has(file) === hiddenDraft.has(file)) continue;
    const title = new DOMParser().parseFromString(artworkMarkup[file] || '', 'text/html').querySelector('h1')?.textContent || file;
    changes.push(`${hiddenDraft.has(file) ? 'Скрыть' : 'Вернуть'} · ${title} · Портфолио`);
  }
  const list = document.querySelector('#changes-list');
  publishAll.hidden = changes.length === 0;
  list.replaceChildren(...(changes.length ? changes : ['Нет изменений к отправке']).map(value => {
    const item = document.createElement('li');
    item.textContent = value;
    return item;
  }));
}

if (sharedCatalog) {
  sharedCatalog.restore().then(setAuthenticated).catch(() => setAuthenticated(false));
} else setAuthenticated(sessionStorage.getItem(SESSION_KEY) === '1' || localStorage.getItem(SESSION_KEY) === '1');
