// Public information pages: home, menu & prices, About, Contact, Terms, Privacy, Refunds, Pickup policy.
// They are rendered on the server as plain HTML so that payment providers (and search engines)
// can read them without running any JavaScript. Cashfree checks for these when you add a website.
module.exports = function mountPages(app, { q, getCafe, esc, pct, BUILD, HOME_CAFE, BUILT_BY, PLATFORM, igHandle, mapLink }) {
  const rupees = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);

  const links = (c) => [
    ['', 'Menu'], ['/pricing', 'Prices'], ['/faq', 'FAQ'], ['/about', 'About us'], ['/contact', 'Contact us'],
    ['/terms', 'Terms & conditions'], ['/privacy', 'Privacy policy'], ['/refund', 'Cancellation & refunds'], ['/shipping', 'Pickup policy'],
  ].map(([p, t]) => `<a href="/c/${esc(c.slug)}${p}">${t}</a>`).join(' · ');

  // turn an email, phone number or web address into a link
  const linkify = (t) => {
    const v = esc(t);
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return `<a href="mailto:${v}">${v}</a>`;
    if (/^[0-9+ -]{8,15}$/.test(t)) return `<a href="tel:${v}">${v}</a>`;
    if (/^https?:\/\//.test(t)) return `<a href="${v}" rel="noopener">${v}</a>`;
    return v;
  };
  const credit = () => `<br><span class="credit">Powered by <a href="/">${esc(PLATFORM.name)}</a>${BUILT_BY ? ` · Website by <b>${esc(BUILT_BY.name)}</b>${BUILT_BY.contact ? ` · want one for your cafe? ${linkify(BUILT_BY.contact)}` : ''}` : ''}</span>`;
  const ig = (c) => { const h = igHandle(c.instagram); return h ? `<a href="https://instagram.com/${esc(h)}" rel="noopener" target="_blank">Instagram @${esc(h)}</a>` : ''; };

  function layout(c, title, body) {
    const logo = c.has_logo ? `<img class="logo" src="/c/${esc(c.slug)}/logo?v=${c.logo_rev}" alt="${esc(c.name)} logo">` : '';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} - ${esc(c.name)}</title><meta name="theme-color" content="#5a2f16"><link rel="icon" href="/icon-192.png">
<link rel="stylesheet" href="/style.css?v=${BUILD}"></head><body>
<div class="hn-strip"><a class="hn-logo" href="/"><img src="/hotsip.svg" alt="" width="26" height="26">${esc(PLATFORM.name)}</a><a class="hn-menu" href="/c/${esc(c.slug)}">🍽 Menu of ${esc(c.name)} →</a></div>
<header class="hero lite"><div class="hero-in"><div class="brand">${logo}<div><div class="eyebrow">${esc(title)}</div><h1>${esc(c.name)}</h1></div></div></div></header>
<div class="wrap legal">${body}
<p><a class="btn" style="text-decoration:none;margin-top:22px" href="/c/${esc(c.slug)}">Order ahead from ${esc(c.name)}</a></p>
<footer class="legal-foot">${links(c)}${ig(c) ? ' · ' + ig(c) : ''}<br>© ${new Date().getFullYear()} ${esc(c.name)}${credit()}</footer></div></body></html>`;
  }

  const contactRows = (c) => [
    c.address ? `<p><b>Address</b><br>${esc(c.address).replace(/\n/g, '<br>')}</p>` : '',
    mapLink(c) ? `<p><b>Location</b><br><a href="${esc(mapLink(c))}" rel="noopener" target="_blank">Get directions on Google Maps</a></p>` : '',
    c.contact_phone ? `<p><b>Phone</b><br><a href="tel:${esc(c.contact_phone)}">${esc(c.contact_phone)}</a></p>` : '',
    c.contact_email ? `<p><b>Email</b><br><a href="mailto:${esc(c.contact_email)}">${esc(c.contact_email)}</a></p>` : '',
    ig(c) ? `<p><b>Instagram</b><br>${ig(c)}</p>` : '',
  ].join('');
  const reach = (c) => [c.contact_phone && `call ${esc(c.contact_phone)}`, c.contact_email && `email ${esc(c.contact_email)}`].filter(Boolean).join(' or ') || 'contact the cafe at the counter';

  const feeLine = (c) => (c.fee_bps > 0
    ? `An online payment fee of ${pct(c.fee_bps)}% of the order value is added to cover the payment gateway's charges. It is shown separately at checkout before you pay.`
    : 'There is no extra online payment fee.');

  const PAGES = {
    about: ['About us', (c) => `
      <h2>About ${esc(c.name)}</h2>
      <p>${esc(c.name)} is a cafe${c.address ? ` at ${esc(c.address)}` : ''}. This website lets you order ahead: scan the QR code at the cafe, choose your items,
      pay online and collect your order at the counter when it is ready, so you spend less time waiting in line.</p>
      <h2>How it works</h2>
      <ol><li>Scan the QR code or open this website and pick your items.</li><li>Enter your name and phone number, and choose when you will pick up.</li>
      <li>Pay securely online (UPI, cards or netbanking, through Cashfree).</li><li>Watch your order status. Collect it at the counter with your order number.</li></ol>`],

    contact: ['Contact us', (c) => `
      <h2>Contact ${esc(c.name)}</h2>
      ${contactRows(c) || '<p>Please ask at the cafe counter.</p>'}
      <p>For anything about an order or a payment, please ${reach(c)} and keep your order number handy. We aim to reply within 1 to 2 working days.</p>
      ${BUILT_BY ? `<h3>Website technical support</h3><p>For problems with this website itself (not with an order), contact ${esc(BUILT_BY.name)}${BUILT_BY.contact ? `: ${linkify(BUILT_BY.contact)}` : ''}.</p>` : ''}`],

    terms: ['Terms & conditions', (c) => `
      <h2>Terms &amp; conditions</h2>
      <p>By placing an order on this website you agree to these terms. The website is run by ${esc(c.name)} ("we", "us").</p>
      <h3>1. Orders and pickup</h3>
      <p>This is an order-ahead and pickup service. We do not deliver. Pickup times are estimates, and busy periods can add a few minutes. Your order is confirmed once payment succeeds and you see an order number.
      Because food is made fresh, paid orders cannot be refunded, except in the cases described in our Cancellation &amp; refund policy.</p>
      <h3>2. Prices and payment</h3>
      <p>All prices are in Indian rupees and are the prices shown on our menu at the time you order. ${feeLine(c)} Payments are processed by Cashfree.
      We never see or store your card, UPI or bank details.</p>
      <h3>3. Your details</h3>
      <p>Please give a correct name and phone number so we can reach you about your order. Please collect your order promptly, because fresh food and drinks are best soon after they are ready.</p>
      <h3>4. Allergies</h3>
      <p>Our kitchen handles milk, nuts, wheat, egg and other common allergens. If you have an allergy, please tell us at the counter before you order.</p>
      <h3>5. Availability and changes</h3>
      <p>Menu items, prices and opening hours can change. The website may sometimes be unavailable. We try to keep it running but cannot promise it will always be.</p>
      <h3>6. Liability</h3>
      <p>To the extent allowed by law, our liability for any order is limited to the amount you paid for it.</p>
      <h3>7. Governing law</h3>
      <p>These terms are governed by the laws of India, and any dispute will be subject to the courts at the place where the cafe is located.</p>
      <h3>8. Contact</h3>
      <p>Questions about these terms: ${reach(c)}.</p>`],

    privacy: ['Privacy policy', (c) => `
      <h2>Privacy policy</h2>
      <p>This explains what information ${esc(c.name)} collects through this website and what we do with it.</p>
      <h3>What we collect</h3>
      <p>Your name, phone number, the items you order, your pickup time and any note you type. If you pay online, the payment is handled by Cashfree. We do not receive or store your card, UPI or bank details.</p>
      <h3>How we use it</h3>
      <p>Only to prepare and hand over your order, to show you its status, to contact you about it, and for our own accounting and dispute records. We do not sell your information or use it for advertising.</p>
      <h3>Who else sees it</h3>
      <p>Cashfree (payments) and the hosting and database services that run this website, only as needed to provide the service. We share information with authorities only if the law requires it.</p>
      <h3>On your device</h3>
      <p>To save you typing, your browser remembers your name, phone number and your latest order number on your own device. You can clear this from your browser settings at any time.</p>
      <h3>How long we keep it</h3>
      <p>Order records are kept for as long as needed for accounting, tax and dispute purposes, and are then deleted.</p>
      <h3>Anonymised statistics</h3>
      <p>The ordering platform (${esc(PLATFORM.name)}) that runs this website may use order data to understand how cafes are doing, for example which items sell at which hours, and to build and test analysis or forecasting tools. For this we use only <b>anonymised</b> data: your name, phone number and notes are removed, and a customer is shown only as a random-looking code that cannot be turned back into a phone number. We do not sell this data and it is not used to identify you.</p>
      <h3>Your choices</h3>
      <p>You can ask us to correct or delete your details by contacting us: ${reach(c)}.</p>`],

    refund: ['Cancellation & refunds', (c) => `
      <h2>Cancellation &amp; refund policy</h2>
      <p>Your food and drinks are made fresh after you order, so <b>orders cannot be refunded once payment is made</b>${c.allow_cancel ? ', with one exception: you can cancel from your order page <b>until the cafe starts preparing it</b>, and we will then refund you to your original payment method within 5 to 7 working days' : ''}. Please check your order before you pay and collect it when it is ready.</p>
      <h3>When we will help</h3>
      <ul>
        <li><b>Payment taken but no order number:</b> the money is normally returned automatically to your original payment method within 5 to 7 working days. If it is not, ${reach(c)} with your phone number and the payment time.</li>
        <li><b>We cannot make your order</b> (for example an item is unavailable or the cafe has to close): we will refund you${c.fee_bps > 0 ? ', including the online payment fee,' : ''} to your original payment method within 5 to 7 working days.</li>
        <li><b>A problem with your food:</b> tell us at the counter right away and we will do our best to put it right.</li>
      </ul>
      <h3>Questions</h3>
      <p>For anything about an order, please ${reach(c)}.</p>`],

    shipping: ['Pickup policy', (c) => `
      <h2>Pickup policy (no shipping)</h2>
      <p>We do not ship or deliver. Every order is collected in person at ${c.address ? esc(c.address) : 'the cafe'}.</p>
      <p>When your order is ready the status page shows <b>Ready for pickup</b>. Tell the staff your order number (shown after you pay) and your name. There is no charge for pickup.</p>
      <p>Orders are usually ready in about ${c.prep_minutes} minutes, or at the time you choose when ordering. Please collect your order soon after it is ready.</p>`],
  };

  const notFound = (res) => res.status(404).type('html').send('<!doctype html><meta charset="utf-8"><title>Not found</title><p style="font-family:sans-serif;padding:24px">Page not found.</p>');


  const DEFAULT_FAQ = (c) => [
    ['How do I order?', 'Open the menu from the QR code, add your items, enter your name and phone number, choose a pickup time and pay online. You get an order number straight away.'],
    ['Where do I collect my order?', `At the counter${c.address ? ` of ${c.address}` : ''}. Tell the staff your order number and name. We do not deliver.`],
    ['How long does it take?', `Usually about ${c.prep_minutes} minutes, or at the time you choose when ordering.`],
    ['How do I pay?', `Online by UPI, card or netbanking.${c.fee_bps > 0 ? ` A small online payment fee (${pct(c.fee_bps)}%) is shown before you pay.` : ''}`],
    ['Can I cancel my order?', c.allow_cancel ? 'Yes, from your order page, until the cafe starts preparing it. After that, please contact the cafe.' : 'Food is made fresh, so paid orders cannot be cancelled online. If something is wrong, please contact the cafe.'],
    ['Who do I contact about my order?', `Please ${reach(c)}, and keep your order number handy.`],
    ['Something is wrong with the website', BUILT_BY ? `Please contact ${BUILT_BY.name}${BUILT_BY.contact ? ' (' + BUILT_BY.contact + ')' : ''}, who looks after this website.` : 'Please tell the cafe staff.'],
  ];
  app.get('/c/:slug/faq', async (req, res) => {
    const c = await getCafe(req.params.slug);
    if (!c) return notFound(res);
    const { rows } = await q('SELECT question, answer FROM faqs WHERE cafe_id=$1 ORDER BY sort, id', [c.id]);
    const all = [...DEFAULT_FAQ(c).map(([a, b]) => ({ question: a, answer: b })), ...rows];
    const body = '<h2>Frequently asked questions</h2>' + all.map((f) => `<h3>${esc(f.question)}</h3><p>${esc(f.answer).replace(/\n/g, '<br>')}</p>`).join('');
    res.set('Cache-Control', 'no-cache').type('html').send(layout(c, 'FAQ', body));
  });
  app.get('/faq', (_req, res) => res.redirect(302, `/c/${HOME_CAFE}/faq`));

  for (const kind of Object.keys(PAGES)) {
    app.get(`/c/:slug/${kind}`, async (req, res) => {
      const c = await getCafe(req.params.slug);
      if (!c) return notFound(res);
      res.set('Cache-Control', 'no-cache').type('html').send(layout(c, PAGES[kind][0], PAGES[kind][1](c)));
    });
    // short addresses for the main cafe, e.g. /terms, /contact (handy to paste into Cashfree)
    if (kind !== 'about' && kind !== 'contact') app.get(`/${kind}`, (_req, res) => res.redirect(302, `/c/${HOME_CAFE}/${kind}`));
  }

  // Menu with prices as plain HTML (the interactive menu is built by JavaScript, which checkers cannot read)
  app.get('/c/:slug/pricing', async (req, res) => {
    const c = await getCafe(req.params.slug);
    if (!c) return notFound(res);
    const { rows } = await q('SELECT category, name, price_paise, available FROM menu_items WHERE cafe_id=$1 ORDER BY sort, id', [c.id]);
    const cats = [...new Set(rows.map((r) => r.category))];
    const body = `<h2>Menu &amp; prices</h2><p>All prices in Indian rupees (₹). ${esc(feeLine(c))}</p>` + cats.map((cat) =>
      `<h3>${esc(cat)}</h3><table class="ptable">${rows.filter((r) => r.category === cat).map((r) =>
        `<tr><td>${esc(r.name)}${r.available ? '' : ' <i>(sold out)</i>'}</td><td>${rupees(r.price_paise)}</td></tr>`).join('')}</table>`).join('');
    res.set('Cache-Control', 'no-cache').type('html').send(layout(c, 'Menu & prices', body));
  });
  app.get('/pricing', (_req, res) => res.redirect(302, `/c/${HOME_CAFE}/pricing`));

  // Cafe logo (stored in the database; the URL carries a revision number so browsers can cache it for long)
  app.get('/c/:slug/logo', async (req, res) => {
    const c = await getCafe(req.params.slug);
    if (!c || !c.has_logo) return res.status(404).end();
    const { rows } = await q('SELECT logo, logo_mime FROM cafes WHERE id=$1', [c.id]);
    res.set({ 'Content-Type': rows[0].logo_mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(rows[0].logo);
  });

};
