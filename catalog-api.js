const sharedCatalog = (() => {
  const { url } = window.DARIA_CATALOG_CONFIG || {};
  if (!url) return null;
  const origin = new URL(url).origin;
  let password;
  async function request(path, method = 'GET', body) {
    const response = await fetch(origin + path, {
      method, body, cache: 'no-store',
      headers: method === 'GET' ? {} : { Authorization: 'Bearer ' + password }
    });
    if (!response.ok) throw Object.assign(new Error('Catalog request failed'), { status: response.status });
    return response.json();
  }
  return {
    async login(login, value) {
      if (login.toLowerCase() !== 'darya.art') throw Object.assign(new Error('Invalid login'), { status: 401 });
      password = value;
      try { await request('/session', 'POST'); } catch (error) { password = undefined; throw error; }
    },
    async restore() { return false; },
    async logout() { password = undefined; },
    read: () => request('/catalog'),
    save: (revision, content) => request('/catalog', 'PUT', JSON.stringify({ revision: revision + 1, content })),
    photoURL(path) {
      return /^[a-f0-9]{64}\.(webp|jpg|png)$/.test(path) ? origin + '/photos/' + path : null;
    },
    async upload(blob) {
      const extensions = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };
      const ext = extensions[blob.type];
      if (!ext) throw new Error('Unsupported photo format');
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
      const filename = [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('') + '.' + ext;
      await request('/photos/' + filename, 'PUT', blob);
      return filename;
    }
  };
})();
