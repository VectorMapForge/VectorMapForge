// Shared by the admin pages: shows who is logged in, with Account and Log out, and goes to
// the login page when the session has ended (any /api call answering 401).
(() => {
  const goLogin = () => location.replace(`/login.html?next=${encodeURIComponent(location.pathname + location.search)}`);
  const realFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await realFetch(...args);
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
    if (res.status === 401 && url.includes('/api/') && !url.includes('/api/auth/')) goLogin();
    if (res.status === 403 && url.includes('/api/') && location.pathname !== '/account.html') {
      res.clone().json().then(d => { if (d?.mustChange) location.replace('/account.html'); }).catch(() => {});
    }
    return res;
  };
  // Upload progress uses XMLHttpRequest: same check.
  const realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (...a) {
    this.addEventListener('load', () => { if (this.status === 401) goLogin(); });
    return realOpen.apply(this, a);
  };

  async function bar() {
    const me = await realFetch('/api/auth/me').then(r => r.json()).catch(() => null);
    if (!me?.loggedIn) return goLogin();
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;bottom:10px;right:12px;z-index:9999;display:flex;gap:10px;align-items:center;' +
      'font:12px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:rgba(255,255,255,.95);' +
      'border:1px solid #ddd;border-radius:16px;padding:4px 12px;box-shadow:0 1px 3px rgba(0,0,0,.1)';
    const who = document.createElement('span');
    who.textContent = `👤 ${me.email}`;
    who.style.color = '#555';
    const link = (text, onclick) => {
      const a = document.createElement('a');
      a.textContent = text; a.href = '#'; a.style.cssText = 'color:#1a73e8;text-decoration:none;font-weight:600';
      a.onclick = e => { e.preventDefault(); onclick(); };
      return a;
    };
    el.append(who,
      link('Account', () => window.open('/account.html', '_blank')),
      link('Log out', async () => { await realFetch('/api/auth/logout', { method: 'POST' }); location.replace('/login.html'); }));
    document.body.appendChild(el);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bar); else bar();
})();
