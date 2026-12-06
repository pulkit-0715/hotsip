// Small helpers shared by the customer and owner pages.
window.emojiFor = (name, cat) => {
  const rules = [
    [/cold|iced|shake|smoothie|juice|lemon|soda|mojito/, '🥤'], [/chai|tea/, '🍵'], [/coffee|latte|cappuccino|espresso|mocha/, '☕'],
    [/burger/, '🍔'], [/sandwich|sub/, '🥪'], [/maggi|noodle|pasta|ramen/, '🍜'], [/fries|chips|nacho/, '🍟'], [/pizza/, '🍕'],
    [/brownie|cake|pastry|cookie|donut|muffin|chocolate/, '🍰'], [/samosa|puff|pakora|momo|dumpling/, '🥟'], [/roll|wrap/, '🌯'],
    [/egg|omelette/, '🍳'], [/paratha|bread|toast|bun/, '🍞'], [/rice|biryani|thali/, '🍛'], [/ice cream|kulfi/, '🍨'], [/mocktail|lagoon|tulip|watermelon/, '🍹'],
  ];
  for (const text of [String(name || '').toLowerCase(), `${name} ${cat}`.toLowerCase()])
    for (const [re, e] of rules) if (re.test(text)) return e;
  return '🍽️';
};

// Links to the information pages (Cashfree and customers like to find these on every page).
window.legalFooter = (el, slug, builtBy, ig) => {
  if (!el || !slug) return;
  const L = [['pricing', 'Prices'], ['faq', 'FAQ'], ['about', 'About'], ['contact', 'Contact'], ['terms', 'Terms'], ['privacy', 'Privacy'], ['refund', 'Refunds'], ['shipping', 'Pickup']];
  el.replaceChildren();
  L.forEach(([p, t], i) => { if (i) el.append(' · '); const a = document.createElement('a'); a.href = `/c/${slug}/${p}`; a.textContent = t; el.append(a); });
  if (ig) { el.append(' · '); const a = document.createElement('a'); a.href = `https://instagram.com/${ig}`; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Instagram'; el.append(a); }
  if (builtBy && builtBy.name) {
    const c = document.createElement('div'); c.className = 'credit';
    c.append('Website by ');
    const b = document.createElement('b'); b.textContent = builtBy.name; c.append(b);
    if (builtBy.contact) c.append(' · want one for your cafe? ' + builtBy.contact);
    el.append(c);
  }
};
