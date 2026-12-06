(() => {
  const $ = (id) => document.getElementById(id);
  const money = (p) => '₹' + (p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const h = (t, a = {}, ...k) => { const e = document.createElement(t); for (const [x, v] of Object.entries(a)) { if (x.startsWith('on')) e.addEventListener(x.slice(2), v); else if (v !== false && v != null) e.setAttribute(x, v); } for (const c of k.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c)); return e; };
  async function api(path, method = 'GET', body) {
    const r = await fetch('/api/platform' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) { location.href = '/login'; throw new Error('login'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong');
    return j;
  }
  const dmy = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const billing = (c) => {
    const now = Date.now(), paid = c.paid_until && new Date(c.paid_until) > now, trial = c.trial_ends_at && new Date(c.trial_ends_at) > now;
    if (paid) return ['Paid until ' + dmy(c.paid_until), 'ok'];
    if (trial) { const d = Math.ceil((new Date(c.trial_ends_at) - now) / 864e5); return [`Free trial ends ${dmy(c.trial_ends_at)} (${d} day${d === 1 ? '' : 's'} left)`, d <= 2 ? 'warn' : 'ok']; }
    if (c.trial_ends_at || c.paid_until) return ['Payment due', 'bad'];
    return ['No trial or payment set', 'warn'];
  };
  const safe = (fn) => (...a) => Promise.resolve(fn(...a)).catch((e) => { if (e.message !== 'login') alert(e.message); });
  const ago = (iso) => { if (!iso) return 'never'; const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`; };
  $('out').onclick = async () => { await fetch('/api/platform/logout', { method: 'POST' }); location.href = '/login'; };

  // Shows the ID + temporary password once, with a ready-to-send message.
  function credentials(title, who, slug, pin) {
    const link = `${location.origin}/login`;
    const msg = `Hello${who ? ' ' + who : ''}, welcome to Hotsip!\n\nYour cafe is ready.\nLog in here: ${link}\nCafe ID: ${slug}\nTemporary password: ${pin}\n\nYou will be asked to choose your own password the first time you log in.`;
    const m = h('div', { class: 'modal' }, h('div', { class: 'box' },
      h('h2', { style: 'font-size:26px' }, title),
      h('p', { class: 'meta' }, 'This password is shown only once. Send it to the owner now.'),
      h('div', { class: 'cred' }, 'Cafe ID: ', h('b', {}, slug), h('br'), 'Password: ', h('b', {}, pin)),
      h('div', { class: 'acts' },
        h('button', { class: 'btn p', onclick: async (e) => { try { await navigator.clipboard.writeText(msg); e.target.textContent = 'Copied ✓'; } catch { prompt('Copy this message:', msg); } } }, 'Copy message'),
        h('a', { class: 'btn g', target: '_blank', rel: 'noopener', href: `https://wa.me/?text=${encodeURIComponent(msg)}` }, 'Send on WhatsApp'),
        h('button', { class: 'btn g', onclick: () => { m.remove(); load(); } }, 'Done'))));
    document.body.append(m);
  }

  function linkModal(j) {
    const msg = `Hello, here is your Hotsip password reset link for ${j.name}. It works once and is valid for 24 hours:\n${j.link}\n\nChoose your own password on that page.`;
    const m = h('div', { class: 'modal' }, h('div', { class: 'box' }, h('h2', { style: 'font-size:26px' }, 'Reset link ready'),
      h('p', { class: 'meta' }, 'Send this link to the owner. It works once and expires in 24 hours.'),
      h('div', { class: 'cred', style: 'word-break:break-all;font-size:13px' }, j.link),
      h('div', { class: 'acts' },
        h('button', { class: 'btn p', onclick: async (e) => { try { await navigator.clipboard.writeText(msg); e.target.textContent = 'Copied ✓'; } catch { prompt('Copy this message:', msg); } } }, 'Copy message'),
        h('a', { class: 'btn g', target: '_blank', rel: 'noopener', href: `https://wa.me/${String(j.phone || '').replace(/\D/g, '').replace(/^(\d{10})$/, '91$1')}?text=${encodeURIComponent(msg)}` }, 'Send on WhatsApp'),
        h('button', { class: 'btn g', onclick: () => { m.remove(); load(); } }, 'Done'))));
    document.body.append(m);
  }

  const load = safe(async () => {
    const [cafes, leads, resets, me] = await Promise.all([api('/cafes'), api('/leads'), api('/resets'), api('/me')]);
    const admins = me.super ? await api('/admins') : [];
    $('who').textContent = me.super ? 'Main admin' : me.name;
    $('app').hidden = false;
    const root = $('root'); root.replaceChildren();
    const tot = cafes.reduce((a, c) => ({ n: a.n + c.total_orders, p: a.p + c.total_paise, tn: a.tn + c.today_orders, tp: a.tp + c.today_paise }), { n: 0, p: 0, tn: 0, tp: 0 });
    root.append(h('h2', { class: 'sec', style: 'margin-top:4px' }, 'Overview'),
      h('div', { class: 'tiles' },
        h('div', { class: 'tile' }, h('small', {}, 'Cafes'), h('b', {}, cafes.length)),
        h('div', { class: 'tile' }, h('small', {}, 'Orders today'), h('b', {}, tot.tn)),
        h('div', { class: 'tile' }, h('small', {}, 'Cafe sales today'), h('b', {}, money(tot.tp))),
        h('div', { class: 'tile' }, h('small', {}, 'Orders ever'), h('b', {}, tot.n))));

    // ---- password reset requests
    if (resets.length) {
      root.append(h('h2', { class: 'sec' }, 'Password reset requests', h('span', { class: 'pill warn', style: 'margin:0' }, `${resets.length} waiting`)));
      resets.forEach((r) => root.append(h('div', { class: 'lead-c' },
        h('div', { class: 'hd' }, h('b', { style: 'font-size:18px' }, r.name), h('span', { class: 'meta' }, `ID ${r.slug} · ${ago(r.created_at)}`)),
        h('div', { class: 'meta', style: 'margin-top:6px' }, 'They gave the registered phone number ', h('b', {}, r.contact_phone), '. Check it is really the owner (for example by messaging that number), then approve and send them the link. The owner chooses their own password, so you never need to tell it to them.'),
        h('div', { class: 'acts' },
          h('button', { class: 'btn ok sm', onclick: safe(async () => { const j = await api(`/resets/${r.id}/approve`, 'POST', {}); linkModal(j); }) }, 'Approve and get link'),
          h('button', { class: 'btn bad sm', onclick: safe(async () => { await api(`/resets/${r.id}`, 'DELETE'); await load(); }) }, 'Decline')))));
    }

    // ---- join requests
    root.append(h('h2', { class: 'sec' }, 'Sign-up requests', leads.length ? h('span', { class: 'pill warn', style: 'margin:0' }, `${leads.length} waiting`) : null));
    if (!leads.length) root.append(h('div', { class: 'empty' }, 'No requests are waiting. New sign-ups will appear here.'));
    leads.forEach((l) => root.append(h('div', { class: 'lead-c' },
      h('div', { class: 'hd' }, h('b', { style: 'font-size:18px' }, l.cafe_name), h('span', { class: 'pill ' + (l.status === 'new' ? 'warn' : 'ok'), style: 'margin:0' }, l.status === 'new' ? 'New' : 'Contacted')),
      h('div', { class: 'meta', style: 'margin-top:6px;line-height:1.7' },
        `Owner: ${l.owner_name} · `, h('a', { href: 'tel:' + l.phone }, l.phone), l.email ? ` · ${l.email}` : '', h('br'),
        [l.address, l.city].filter(Boolean).join(', ') || 'No address given', l.instagram ? ` · Instagram @${l.instagram}` : '',
        l.message ? h('br') : null, l.message ? `“${l.message}”` : null, h('br'), `Received ${ago(l.created_at)}`),
      h('div', { class: 'acts' },
        h('button', { class: 'btn ok sm', onclick: safe(async () => { if (!confirm(`Approve ${l.cafe_name} and create its login?`)) return; const j = await api(`/leads/${l.id}/approve`, 'POST', {}); credentials('Cafe approved 🎉', l.owner_name, j.slug, j.pin); }) }, 'Approve and create login'),
        l.status === 'new' ? h('button', { class: 'btn g sm', onclick: safe(async () => { await api(`/leads/${l.id}`, 'PATCH', { status: 'contacted' }); await load(); }) }, 'Mark as contacted') : null,
        h('button', { class: 'btn bad sm', onclick: safe(async () => { if (confirm(`Decline the request from ${l.cafe_name}?`)) { await api(`/leads/${l.id}`, 'PATCH', { status: 'declined' }); await load(); } }) }, 'Decline')))));

    // ---- cafes
    root.append(h('h2', { class: 'sec' }, 'Cafes'));
    const cl = h('div', { class: 'cl' }); root.append(cl);
    if (!cafes.length) cl.append(h('div', { class: 'empty' }, 'No cafes yet.'));
    for (const c of cafes) {
      const days = c.last_order_at ? (Date.now() - new Date(c.last_order_at)) / 864e5 : null;
      const health = !c.active ? ['Paused', 'bad'] : days === null ? ['No orders yet', 'warn'] : days <= 3 ? ['Doing well', 'ok'] : ['Quiet for ' + Math.floor(days) + ' days', 'warn'];
      cl.append(h('div', { class: 'cc' },
        h('div', { class: 'hd' }, h('div', {}, h('h3', {}, c.name), h('div', { class: 'id' }, 'ID: ' + c.slug)), h('span', { class: 'pill ' + health[1], style: 'margin:0' }, health[0])),
        h('div', { style: 'margin-top:8px' },
          h('span', { class: 'pill ' + (c.active ? 'ok' : 'bad') }, c.active ? 'Service on' : 'Service stopped'),
          h('span', { class: 'pill ' + (c.is_open ? 'ok' : 'warn') }, c.is_open ? 'Taking orders' : 'Closed'),
          h('span', { class: 'pill ' + (c.mode === 'live' ? 'ok' : 'warn') }, c.mode === 'live' ? 'Live payments' : c.mode === 'test' ? 'Test payments' : 'Demo payments')),
        h('div', { class: 'g' }, h('div', {}, 'Orders today', h('b', {}, c.today_orders)), h('div', {}, 'Sales today', h('b', {}, money(c.today_paise))), h('div', {}, 'Orders ever', h('b', {}, c.total_orders)), h('div', {}, 'Sales ever', h('b', {}, money(c.total_paise)))),
        (() => { const [t, k] = billing(c); return h('div', { style: 'margin-top:8px' }, h('span', { class: 'pill ' + k }, '💰 ' + t), c.insights_requested ? h('span', { class: 'pill warn' }, 'Insights requested') : null, c.insights_enabled ? h('span', { class: 'pill ok' }, 'Insights on') : null); })(),
        h('div', { class: 'cred', style: 'font-size:15px;margin:10px 0' }, 'Cafe ID: ', h('b', {}, c.slug), h('br'),
          c.temp_password ? ['Password: ', h('b', {}, c.temp_password), h('span', { class: 'meta' }, ' (temporary, owner has not changed it yet)')]
            : h('span', { class: 'meta' }, 'Password: set by the owner, so it is private. Use Reset password to issue a new one.')),
        h('div', { class: 'meta' }, `Last order ${ago(c.last_order_at)} · Owner last logged in ${ago(c.last_login_at)} · ${c.menu_items} menu items${c.must_change_pin ? ' · still using the temporary password' : ''}`),
        h('div', { class: 'acts' },
          h('button', { class: 'btn g sm', onclick: safe(async () => { const d = prompt(`Free trial for ${c.name} ends on (YYYY-MM-DD). Leave empty to clear it:`, c.trial_ends_at ? new Date(c.trial_ends_at).toISOString().slice(0, 10) : ''); if (d === null) return; await api(`/cafes/${c.slug}`, 'PATCH', { trial_ends_at: d.trim() || null }); await load(); }) }, 'Set trial end'),
          h('button', { class: 'btn g sm', onclick: safe(async () => { const n = prompt(`Payment received from ${c.name}. How many months are paid? (1-12)`, '1'); if (n === null) return; await api(`/cafes/${c.slug}`, 'PATCH', { paid_months: Number(n) }); await load(); }) }, 'Mark paid'),
          h('button', { class: 'btn g sm', onclick: safe(async () => { if (c.insights_enabled && !confirm('Switch Insights off for this cafe?')) return; await api(`/cafes/${c.slug}`, 'PATCH', { insights_enabled: !c.insights_enabled }); await load(); }) }, c.insights_enabled ? 'Lock Insights' : 'Unlock Insights'),
          h('a', { class: 'btn p sm', href: `/c/${c.slug}/admin`, target: '_blank' }, 'Open owner dashboard'),
          h('a', { class: 'btn g sm', href: `/c/${c.slug}/admin#settings`, target: '_blank' }, c.mode === 'demo' ? 'Set up payments' : 'Payment settings'),
          h('a', { class: 'btn g sm', href: `/c/${c.slug}`, target: '_blank' }, 'Customer page'),
          h('button', { class: 'btn g sm', onclick: safe(async () => { if (confirm(`Reset the password for ${c.name}? The old one stops working.`)) { const j = await api(`/cafes/${c.slug}`, 'PATCH', { reset_pin: true }); credentials('Password reset', '', c.slug, j.pin); } }) }, 'Reset password'),
          h('button', { class: 'btn sm ' + (c.active ? 'bad' : 'ok'), onclick: safe(async () => {
            if (c.active && !confirm(`Stop service for ${c.name}? Customers cannot order and the owner cannot log in until you resume.`)) return;
            await api(`/cafes/${c.slug}`, 'PATCH', { active: !c.active }); await load();
          }) }, c.active ? 'Stop service' : 'Start service'),
          h('button', { class: 'btn bad sm', onclick: safe(async () => {
            const t = prompt(`This permanently deletes ${c.name} with its menu, offers and order history.\n\nType the cafe ID (${c.slug}) to confirm:`);
            if (t === null) return;
            if (t.trim().toLowerCase() !== c.slug) return alert('That did not match, so nothing was deleted.');
            await api(`/cafes/${c.slug}`, 'DELETE'); await load();
          }) }, 'Delete cafe'))));
    }

    // ---- manual add + downloads
    const name = h('input', { type: 'text', placeholder: 'Cafe name', maxlength: 60 });
    const sl = h('input', { type: 'text', placeholder: 'Cafe ID (optional), e.g. brew-house', maxlength: 40, autocapitalize: 'off' });
    const aid = h('input', { type: 'text', placeholder: 'Admin ID (3-20 letters or numbers)', maxlength: 20, autocapitalize: 'off' });
    const anm = h('input', { type: 'text', placeholder: 'Name', maxlength: 40 });
    const apw = h('input', { type: 'text', placeholder: 'Password (at least 8 characters)', maxlength: 72, autocomplete: 'off' });
    const adminBox = me.super ? h('details', { class: 'add', open: admins.length ? true : null }, h('summary', {}, `Admins (${admins.length + 1})`), h('div', { style: 'padding-bottom:16px' },
      h('p', { class: 'meta' }, 'You are the main admin. Other admins can do everything except manage admins. Each has their own password and can change it. You can switch one off or remove one at any time.'),
      ...admins.map((a) => h('div', { class: 'lead-c', style: 'margin:8px 0' }, h('div', { class: 'hd' }, h('b', {}, `${a.name} (${a.username})`), h('span', { class: 'pill ' + (a.active ? 'ok' : 'bad'), style: 'margin:0' }, a.active ? 'Active' : 'Switched off')),
        h('div', { class: 'acts' },
          h('button', { class: 'btn g sm', onclick: safe(async () => { const pw = prompt(`New password for ${a.name} (at least 8 characters):`); if (!pw) return; await api(`/admins/${a.id}`, 'PATCH', { password: pw }); alert('Password changed. Tell them the new password.'); }) }, 'Set new password'),
          h('button', { class: 'btn g sm', onclick: safe(async () => { await api(`/admins/${a.id}`, 'PATCH', { active: !a.active }); await load(); }) }, a.active ? 'Switch off' : 'Switch on'),
          h('button', { class: 'btn bad sm', onclick: safe(async () => { if (confirm(`Remove ${a.name} as an admin?`)) { await api(`/admins/${a.id}`, 'DELETE'); await load(); } }) }, 'Remove')))),
      h('b', { style: 'display:block;margin-top:12px' }, 'Add an admin'), aid, anm, apw,
      h('button', { class: 'btn p sm', style: 'margin-top:12px', onclick: safe(async () => { await api('/admins', 'POST', { username: aid.value, name: anm.value, password: apw.value }); alert(`Admin added. They log in at /login with ID "${aid.value.trim().toLowerCase()}" and the password you set.`); await load(); }) }, 'Add admin'))) : null;
    const cur = h('input', { type: 'password', placeholder: 'Current password', autocomplete: 'current-password' }), npw = h('input', { type: 'password', placeholder: 'New password (at least 8 characters)', autocomplete: 'new-password' });
    const myBox = !me.super ? h('details', { class: 'add' }, h('summary', {}, 'Change my password'), h('div', { style: 'padding-bottom:16px' }, cur, npw,
      h('button', { class: 'btn p sm', style: 'margin-top:12px', onclick: safe(async () => { await api('/change-password', 'POST', { current: cur.value, password: npw.value }); cur.value = npw.value = ''; alert('Your password has been changed.'); }) }, 'Change password'))) : null;
    root.append(h('h2', { class: 'sec' }, 'More'), ...[adminBox, myBox].filter(Boolean),
      h('details', { class: 'add' }, h('summary', {}, 'Add a cafe by hand'), h('div', { style: 'padding-bottom:16px' }, name, sl,
        h('button', { class: 'btn p sm', style: 'margin-top:12px', onclick: safe(async () => { const j = await api('/cafes', 'POST', { name: name.value, slug: sl.value }); credentials('Cafe created', '', j.slug, j.pin); }) }, 'Create cafe'))),
      h('details', { class: 'add' }, h('summary', {}, 'Download data (anonymised CSV)'), h('div', { style: 'padding-bottom:16px' },
        h('p', { class: 'meta' }, 'No names, phone numbers or notes. Customers appear only as a coded reference. Download regularly, as this is your own copy of the data.'),
        h('div', { class: 'acts' }, ['orders', 'order_items', 'menu', 'cafes'].map((k) => h('a', { class: 'btn g sm', href: `/api/platform/export/${k}.csv` }, `${k}.csv`))))));
  });
  load();
  setInterval(() => { if (!document.hidden && !document.querySelector('.modal')) load(); }, 20000);
})();
