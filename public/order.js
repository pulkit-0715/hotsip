(() => {
  const id = location.pathname.split('/')[2];
  const root = document.getElementById('root');
  const money = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
  const h = (t, a = {}, ...k) => { const e = document.createElement(t); for (const [x, v] of Object.entries(a)) e.setAttribute(x, v); for (const c of k.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c)); return e; };
  const ORDER = ['new', 'preparing', 'ready'];
  const LABEL = { new: 'Received', preparing: 'Preparing', ready: 'Ready' };
  let last = '', timer;

  async function tick() {
    let o;
    try { const r = await fetch(`/api/orders/${id}`); if (!r.ok) throw 0; o = await r.json(); }
    catch { if (!last) root.replaceChildren(h('p', { class: 'mute' }, 'Could not load this order. Retrying…')); return; }
    document.getElementById('cafe').textContent = o.cafe_name;
    const ml = document.getElementById('menuLink'); if (ml) { ml.href = `/c/${o.cafe_slug}`; ml.textContent = `🍽 Menu of ${o.cafe_name} →`; ml.hidden = false; }
    document.title = `Order #${o.display_no || ''} - ${o.cafe_name}`;
    const sig = o.status + o.display_no + (o.can_cancel ? 'c' : ''); if (sig === last) return; last = sig;
    root.replaceChildren();
    const finished = o.status === 'done' || o.status === 'cancelled';

    if (o.status === 'awaiting_payment') {
      root.append(h('div', { class: 'ticket' }, h('h2', {}, 'Waiting for payment…'),
        h('p', { class: 'mute' }, 'If you already paid, this page updates in a few seconds. If you closed the payment window, go back to the menu and place the order again.')));
    } else if (o.status === 'cancelled') {
      root.append(h('div', { class: 'ticket' }, h('h2', {}, 'Order cancelled'),
        h('p', { class: 'mute' }, o.cancelled_by === 'customer' ? 'You cancelled this order. The cafe will refund you to your original payment method. If you do not hear from them, contact the cafe.' : 'This order was cancelled by the cafe. They will refund you, or please speak to them at the counter or call them.')));
    } else {
      const title = { new: 'Order received', preparing: 'Being prepared…', ready: 'Ready for pickup! 🎉', done: 'Picked up. Enjoy! ☕' }[o.status];
      const t = h('div', { class: 'ticket' + (o.status === 'ready' ? ' ready' : '') },
        h('div', { class: 'lbl' }, 'Your order number'), h('div', { class: 'bigno' }, '#' + o.display_no), h('h2', {}, title));
      if (!finished) {
        const idx = ORDER.indexOf(o.status);
        t.append(h('div', { class: 'steps' }, ORDER.map((s, i) => h('div', { class: 's' + (i <= idx ? ' on' : '') + (i < idx ? ' link' : '') + (i === idx ? ' cur' : '') }, LABEL[s]))));
      }
      t.append(h('div', { class: 'mute' }, o.pickup === 'asap' ? 'Pickup: as soon as ready' : `Pickup around ${o.pickup}`));
      root.append(t);
      const card = h('div', { class: 'card', style: 'text-align:left' });
      for (const l of o.items) card.append(h('div', { class: 'sum' }, h('span', {}, `${l.qty} × ${l.name}`), h('span', {}, money(l.qty * l.price_paise))));
      if (o.discount_paise > 0) card.append(h('div', { class: 'sum sub' }, h('span', {}, `Discount (${o.discount_code})`), h('span', {}, '−' + money(o.discount_paise))));
      if (o.fee_paise > 0) card.append(h('div', { class: 'sum sub' }, h('span', {}, 'Online payment fee'), h('span', {}, money(o.fee_paise))));
      card.append(h('div', { class: 'sum tot' }, h('span', {}, 'Paid'), h('span', {}, money(o.total_paise))));
      if (o.note) card.append(h('div', { class: 'mute', style: 'font-size:13px;margin-top:6px' }, 'Your note: ' + o.note));
      root.append(card);
      if (o.status === 'ready' && 'vibrate' in navigator) navigator.vibrate(300);
    }
    if (o.can_cancel) root.append(h('button', { class: 'btn sec', style: 'margin:12px 0 0', onclick: async () => {
      if (!confirm('Cancel this order? The cafe will refund you.')) return;
      const r = await fetch(`/api/orders/${id}/cancel`, { method: 'POST' }); const j = await r.json().catch(() => ({}));
      if (!r.ok) alert(j.error || 'Could not cancel'); last = ''; tick();
    } }, 'Cancel order'));
    else if (['new', 'preparing', 'ready'].includes(o.status) && o.cafe_phone) root.append(h('p', { class: 'mute', style: 'font-size:13px;margin:12px 0 0' }, 'Need help with this order? Call ', h('a', { href: 'tel:' + o.cafe_phone }, o.cafe_phone), '.'));
    root.append(h('a', { href: `/c/${o.cafe_slug}`, class: finished ? 'btn' : 'btn sec', style: 'margin:18px 0;text-decoration:none' }, finished ? 'Order again' : 'Order something else'));
    const foot = h('footer', { class: 'legal-foot' }); root.append(foot); window.legalFooter(foot, o.cafe_slug, o.built_by);
    try { localStorage.setItem('cafe_last_order', id); } catch {}
    if (finished) clearInterval(timer);
  }
  tick(); timer = setInterval(tick, 5000);
})();
