// Hotsip's own website: home, About us, Contact, Join (sign up), Log in, Find a cafe, Terms and Privacy.
// Server-rendered HTML with a small script for the menu, forms, find-a-cafe search and the hover effects.
module.exports = function mountSite(app, { esc, BUILD, BUILT_BY, PLATFORM, igHandle }) {
  const N = esc(PLATFORM.name);
  const year = new Date().getFullYear();
  const lead = PLATFORM.team[0] || {};
  const igUrl = (h) => `https://instagram.com/${esc(h)}`;
  const leadIg = igHandle(lead.instagram) || igHandle(PLATFORM.instagram);
  const phone = BUILT_BY && /^[0-9+ -]{8,15}$/.test(BUILT_BY.contact || '') ? BUILT_BY.contact : '';
  const digits = phone.replace(/\D/g, '');
  const wa = digits.length === 10 ? '91' + digits : digits.length >= 11 ? digits : '';
  const nav = [['/#about', 'About us'], ['/#how', 'How it works'], ['/#owners', 'For cafes'], ['/contact', 'Contact']];

  const layout = (title, body, { desc = '', script = '' } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}${title === PLATFORM.name ? '' : ' | ' + N}</title>
<meta name="description" content="${esc(desc || `${PLATFORM.name} lets you order ahead from your cafe's menu, pay online and collect without queuing.`)}"><meta name="theme-color" content="#4a2410">
<link rel="icon" type="image/svg+xml" href="/hotsip.svg"><link rel="apple-touch-icon" href="/icon-192.png"><link rel="stylesheet" href="/site.css?v=${BUILD}"></head><body>
<div class="prog" id="pg"></div>
<header class="nav" id="nav"><div class="w"><a class="logo-l" href="/" aria-label="${N} home"><img src="/hotsip.svg" alt="" width="34" height="34">${N}</a>
<nav class="links">${nav.map(([h, t]) => `<a href="${h}">${t}</a>`).join('')}</nav><span class="sp"></span>
<a class="btn g sm" href="/order">Order food</a><a class="btn g sm" href="/login">Log in</a><a class="btn p sm" href="/join">Sign up</a><button class="burger" id="bg" aria-label="Menu">☰</button></div>
<div class="mnav" id="mn">${nav.map(([h, t]) => `<a href="${h}">${t}</a>`).join('')}<a href="/order">Order food</a><a href="/login">Log in</a></div></header>
${body}
<footer class="f"><div class="w"><div class="cols"><div><a class="logo-l" href="/" style="padding:0;opacity:1"><img src="/hotsip.svg" alt="" width="34" height="34">${N}</a>
<p style="max-width:330px;opacity:.8;margin:12px 0 0">${esc(PLATFORM.tagline)} A student-run team helping local cafes take orders from a QR code.</p></div>
<div><h4>Explore</h4><a href="/">Home</a><a href="/order">Order food</a><a href="/about">About us</a><a href="/contact">Contact support</a></div>
<div><h4>For cafes</h4><a href="/join">Sign up your cafe</a><a href="/login">Log in</a>${phone ? `<a href="tel:${esc(phone)}">${esc(phone)}</a>` : ''}${leadIg ? `<a href="${igUrl(leadIg)}" target="_blank" rel="noopener">Instagram @${esc(leadIg)}</a>` : ''}${PLATFORM.instagram && PLATFORM.instagram !== leadIg ? `<a href="${igUrl(PLATFORM.instagram)}" target="_blank" rel="noopener">Instagram @${esc(PLATFORM.instagram)}</a>` : ''}<a href="/legal/terms">Terms of use</a><a href="/legal/privacy">Privacy policy</a></div></div>
<div class="copy">© ${year} ${N}. Made with care for local cafes.</div></div></footer>
<script>${BASE_JS}${script}</script></body></html>`;

  const BASE_JS = `(()=>{
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const nav=$('#nav'),pg=$('#pg'),reduce=matchMedia('(prefers-reduced-motion:reduce)').matches,fine=matchMedia('(hover:hover) and (pointer:fine)').matches;
const onScroll=()=>{nav.classList.toggle('sc',scrollY>6);const m=document.documentElement.scrollHeight-innerHeight;pg.style.transform='scaleX('+(m>0?scrollY/m:0)+')'};
addEventListener('scroll',onScroll,{passive:true});onScroll();
$('#bg').onclick=()=>$('#mn').classList.toggle('open');
$$('#mn a').forEach(a=>a.addEventListener('click',()=>$('#mn').classList.remove('open')));
const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}}),{threshold:.12});
$$('.rv').forEach(el=>io.observe(el));
if(fine&&!reduce){
  $$('.spot').forEach(el=>el.addEventListener('pointermove',e=>{const r=el.getBoundingClientRect();el.style.setProperty('--mx',(e.clientX-r.left)+'px');el.style.setProperty('--my',(e.clientY-r.top)+'px')}));
  $$('[data-tilt]').forEach(el=>{el.addEventListener('pointermove',e=>{const r=el.getBoundingClientRect(),x=(e.clientX-r.left)/r.width-.5,y=(e.clientY-r.top)/r.height-.5;el.style.transform='perspective(800px) rotateY('+(x*14)+'deg) rotateX('+(-y*14)+'deg) translateY(-4px)';el.style.animation='none'});
    el.addEventListener('pointerleave',()=>{el.style.transform='';el.style.animation=''})});
  $$('.mag').forEach(el=>{el.addEventListener('pointermove',e=>{const r=el.getBoundingClientRect();el.style.transform='translate('+((e.clientX-r.left-r.width/2)*.18)+'px,'+((e.clientY-r.top-r.height/2)*.28)+'px)'});el.addEventListener('pointerleave',()=>el.style.transform='')});
  const hero=$('.hero');if(hero)hero.addEventListener('pointermove',e=>{const x=e.clientX/innerWidth-.5,y=e.clientY/innerHeight-.5;$$('[data-par]',hero).forEach(b=>{const d=Number(b.dataset.par);b.style.transform='translate('+(x*d)+'px,'+(y*d)+'px)'})});
}
const rot=$('.rot');if(rot&&!reduce){const w=['chai','coffee','shake','sandwich','snack'];let i=0;setInterval(()=>{rot.classList.add('out');setTimeout(()=>{i=(i+1)%w.length;rot.textContent=w[i];rot.classList.remove('out')},350)},2200)}
})();`;

  const page = (path, title, body, opts) => app.get(path, (_req, res) => res.set('Cache-Control', 'no-cache').type('html').send(layout(title, body, opts)));
  const startCards = `<div class="act">
<a class="card spot rv big mag" href="/login"><div class="ic">🔑</div><h3>Log in</h3><p>Cafe owners and the ${N} admin use the same page. Enter your ID and password to manage orders, your menu and settings.</p><span class="go">Go to log in <span>→</span></span></a>
<a class="card spot rv mag" href="/join"><div class="ic">📝</div><h3>Sign up your cafe</h3><p>Send us your cafe's details. We review every request and then send you your ID and password.</p><span class="go">Sign up now <span>→</span></span></a>
<a class="card spot rv mag" href="/contact"><div class="ic">💬</div><h3>Contact support</h3><p>Questions, or need help with your account? Speak to a real person on call, WhatsApp or Instagram.</p><span class="go">Get in touch <span>→</span></span></a></div>
<div class="cust rv"><span>Hungry? Looking for a cafe to order from?</span><a class="btn g sm" href="/order">Order food now</a></div>`;

  // ---------------- home
  page('/', PLATFORM.name, `
<section class="hero"><div class="blob a" data-par="40"></div><div class="blob b" data-par="-30"></div><div class="w"><div>
  <span class="eyebrow">QR order-ahead for cafes</span>
  <h1>Your favourite <span class="rot">chai</span>, ready when you arrive.</h1>
  <p class="lead">${N} lets you order from your cafe's menu on your phone, pay online and collect at the counter. There is no app to install and no queue to stand in.</p>
  <div class="cta"><a class="btn p lg mag" href="/order">Order food now</a><a class="btn g lg mag" href="/login">Log in</a></div>
  <p class="note">Running a cafe? <a href="/join">Sign up your cafe</a> and we will set everything up for you.</p></div>
  <div class="mock" data-tilt aria-hidden="true"><div class="bar"><img src="/hotsip.svg" alt="">${N}</div>
  <div class="tk"><small>Your order number</small><b>#24</b><div style="font-weight:800;margin-top:6px">Ready for pickup! 🎉</div>
  <div class="st"><i>Received</i><i>Preparing</i><i>Ready</i></div></div>
  <div class="it"><span>2 × Masala Chai</span><span>₹60</span></div><div class="it"><span>1 × Veg Sandwich</span><span>₹90</span></div></div></div></section>
<div class="strip"><span>No app to install</span><span>Pay online</span><span>Live order updates</span><span>Set up for you</span><span>Support included</span></div>

<section class="s" id="about"><div class="w"><div class="sh rv"><span class="eyebrow">About us</span><h2>Built for local cafes and the people who love them.</h2>
<p>We are a student-run team that believes a good cafe should never lose a customer to a long queue. Move your cursor over the cards to explore what we stand for.</p></div>
<div class="abt">
<div class="card spot rv"><div class="num">01</div><h3>Our mission</h3><p>To help neighbourhood cafes serve more people, faster, with simple technology that they own and control.</p></div>
<div class="card spot rv"><div class="num">02</div><h3>Local first</h3><p>Independent cafes are part of what makes a place feel like home. We want them to thrive and keep their customers.</p></div>
<div class="card spot rv"><div class="num">03</div><h3>Fair and simple</h3><p>Easy tools, clear pricing and honest support. No cafe should ever be surprised by a charge.</p></div>
<div class="card spot rv"><div class="num">04</div><h3>Your data is yours</h3><p>Each cafe sees only its own orders. Any data we study to improve ${N} is anonymised first.</p></div></div>
<p class="say rv">Shorter queues mean happier customers, <em>busier cafes</em> and more time for people to enjoy their neighbourhood.</p>
<div class="sh rv" style="margin-top:50px"><h2 style="font-size:28px">Meet the team</h2></div>
<div class="team">${PLATFORM.team.map((m) => `<div class="card spot person rv"><div class="av">${esc(m.name.charAt(0))}</div><div><h3>${esc(m.name)}</h3><div class="role">${esc(m.role)}</div><p>${esc(m.blurb)}</p>${igHandle(m.instagram) ? `<p style="margin-top:8px"><a href="${igUrl(igHandle(m.instagram))}" target="_blank" rel="noopener">Instagram @${esc(igHandle(m.instagram))}</a></p>` : ''}</div></div>`).join('')}</div>
<p class="note rv" style="margin-top:22px"><a href="/about">Read our full story →</a></p></div></section>

<section class="s alt" id="how"><div class="w"><div class="sh rv"><span class="eyebrow">How it works</span><h2>Scan. Order. Collect.</h2><p>Three simple steps for customers, and one clear screen for the cafe.</p></div>
<div class="grid g3"><div class="card spot rv"><div class="ic">📱</div><h3>1. Scan</h3><p>Scan the QR code at the cafe. The menu opens instantly, with search and photos.</p></div>
<div class="card spot rv"><div class="ic">💳</div><h3>2. Order and pay</h3><p>Choose your items, apply any offer and pay online with UPI, card or net banking.</p></div>
<div class="card spot rv"><div class="ic">☕</div><h3>3. Collect</h3><p>Follow your order's progress, then show your pickup code at the counter when it is ready.</p></div></div></div></section>

<section class="s" id="owners"><div class="w"><div class="sh rv"><span class="eyebrow">For cafe owners</span><h2>Everything you need, nothing you do not.</h2><p>Your own login gives you a simple dashboard that works on any phone or computer.</p></div>
<div class="grid g3">
<div class="card spot rv"><div class="ic">🔔</div><h3>Live orders</h3><p>New orders appear instantly with a sound alert. Move each one from received to preparing to ready in a single tap.</p></div>
<div class="card spot rv"><div class="ic">🍽️</div><h3>Menu and stock</h3><p>Update prices, add photos, mark items out of stock, or pause online ordering at any time.</p></div>
<div class="card spot rv"><div class="ic">🏷️</div><h3>Discount codes</h3><p>Create a percentage or flat discount. Customers can see it and apply it at checkout while it is live.</p></div>
<div class="card spot rv"><div class="ic">📷</div><h3>Pickup scanner</h3><p>Scan the code on the customer's phone to find their order and hand it over without any mix-ups.</p></div>
<div class="card spot rv"><div class="ic">📍</div><h3>Your cafe's page</h3><p>Add your location, Instagram, contact details and answers to common questions.</p></div>
<div class="card spot rv"><div class="ic">🛟</div><h3>Real support</h3><p>We set up your menu and QR code, and a real person helps if anything goes wrong.</p></div></div></div></section>

<section class="s alt" id="start"><div class="w"><div class="sh rv"><span class="eyebrow">Get started</span><h2>Where would you like to go?</h2><p>Choose the option that fits you.</p></div>${startCards}</div></section>`,
  { desc: `${PLATFORM.name} lets you order ahead from your cafe's menu, pay online and collect without queuing. Cafes can sign up in minutes.` });

  // ---------------- about (full page)
  page('/about', 'About us', `
<div class="ph"><div class="w"><span class="eyebrow">About ${N}</span><h1>Better cafes. Better neighbourhoods.</h1>
<p class="lead" style="margin-top:12px">We are a small student team building simple tools that help local cafes spend less time managing queues and more time looking after their customers.</p></div></div>
<section class="s"><div class="w prose rv"><h2>Why we exist</h2>
<p>Most local cafes are friendly, busy places run by people who care about their customers. At peak hours, however, the counter turns into a queue, orders get missed, and the owner has little time left to think about growth. Large food apps charge high commissions and put their own brand ahead of the cafe's.</p>
<p>${N} is our answer: a straightforward order-ahead system that belongs to the cafe. It runs under the cafe's own name, the cafe stays in control of its menu and its customers, and the technology is easy enough that nobody needs to learn anything new.</p>
<h2>How we work</h2>
<div class="val"><div class="card spot"><div class="ic">1</div><h3>We listen first</h3><p>We talk with the owner about how the cafe runs, when it gets busy and what would genuinely help.</p></div>
<div class="card spot"><div class="ic">2</div><h3>We set it up</h3><p>We put your menu, prices and logo online and give you a QR code and your own login. You install nothing.</p></div>
<div class="card spot"><div class="ic">3</div><h3>You run your day</h3><p>Orders arrive live, customers pay online, and you hand over ready orders with a quick scan.</p></div>
<div class="card spot"><div class="ic">4</div><h3>We keep improving</h3><p>We fix problems quickly, help you promote your offers and add features based on what cafes ask for.</p></div></div>
<h2>What we believe in</h2>
<p><b>Local first.</b> Neighbourhood cafes are part of what makes a place feel like home. We want them to thrive, and we want the money customers spend to stay with them.</p>
<p><b>Simple and fair.</b> The tools should be easy to use, the pricing should be clear, and no cafe should ever be surprised by a charge.</p>
<p><b>Your data is yours.</b> Each cafe sees only its own orders. Customer names and phone numbers are never shared between cafes, and any data we study to improve ${N} is anonymised first.</p>
<h2>How we support the community</h2>
<ul><li><b>Shorter queues and happier neighbourhoods.</b> Less time waiting at the counter means more time to enjoy the cafe and each other.</li>
<li><b>Technology for small businesses.</b> We give independent cafes the kind of ordering tools that large chains have, without the cost and complexity.</li>
<li><b>Marketing support.</b> Our team helps cafes promote their offers and share their story on social media, so that more people discover them.</li>
<li><b>A team that learns in public.</b> We are building ${N} as students, with real cafes and real customers, and we welcome feedback from every owner we work with.</li></ul></div></section>
<section class="s alt"><div class="w"><div class="sh rv"><span class="eyebrow">Our team</span><h2>The people behind ${N}</h2></div>
<div class="team">${PLATFORM.team.map((m) => `<div class="card spot person rv"><div class="av">${esc(m.name.charAt(0))}</div><div><h3>${esc(m.name)}</h3><div class="role">${esc(m.role)}</div><p>${esc(m.blurb)}</p>${igHandle(m.instagram) ? `<p style="margin-top:8px"><a href="${igUrl(igHandle(m.instagram))}" target="_blank" rel="noopener">Instagram @${esc(igHandle(m.instagram))}</a></p>` : ''}</div></div>`).join('')}</div></div></section>
<section class="s"><div class="w">${startCards}</div></section>`, { desc: `About ${PLATFORM.name}: a student-run team helping local cafes take orders from a QR code.` });

  // ---------------- contact support
  page('/contact', 'Contact support', `
<div class="ph"><div class="w"><span class="eyebrow">Contact support</span><h1>We are here to help.</h1><p class="lead" style="margin-top:12px">Questions about joining ${N}, or need help with your login? Get in touch and a real person will reply.</p></div></div>
<section class="s" style="padding-top:20px"><div class="w"><div class="grid g3">
${phone ? `<a class="card spot rv" style="text-decoration:none;color:inherit" href="tel:${esc(phone)}"><div class="ic">📞</div><h3>Call us</h3><p>${esc(lead.name || BUILT_BY.name)}, tech support and admin.</p><p style="margin-top:10px;font-weight:800;color:var(--brown)">${esc(phone)}</p></a>` : ''}
${wa ? `<a class="card spot rv" style="text-decoration:none;color:inherit" href="https://wa.me/${wa}" target="_blank" rel="noopener"><div class="ic">💬</div><h3>WhatsApp</h3><p>Send us a message and we will reply as soon as we can.</p><p style="margin-top:10px;font-weight:800;color:var(--brown)">Message on WhatsApp</p></a>` : ''}
${leadIg ? `<a class="card spot rv" style="text-decoration:none;color:inherit" href="${igUrl(leadIg)}" target="_blank" rel="noopener"><div class="ic">📸</div><h3>Instagram</h3><p>Message ${esc(lead.name || 'us')} on Instagram.</p><p style="margin-top:10px;font-weight:800;color:var(--brown)">@${esc(leadIg)}</p></a>` : ''}
<a class="card spot rv" style="text-decoration:none;color:inherit" href="/join"><div class="ic">📝</div><h3>Sign up your cafe</h3><p>Fill in a short form and we will get back to you.</p><p style="margin-top:10px;font-weight:800;color:var(--brown)">Open the form</p></a></div>
<p class="note rv" style="margin-top:26px">Are you a customer with a question about an order? Please contact the cafe directly. You can find its phone number on the cafe's own Contact page.</p></div></section>`);

  // ---------------- find a cafe (for customers who land here)
  page('/order', 'Order food', `
<div class="ph"><div class="w"><span class="eyebrow">Order food</span><h1>Find your cafe.</h1><p class="lead" style="margin-top:12px">Search for the cafe you would like to order from, then open its menu. You can also scan the QR code at the cafe to go straight to its menu.</p></div></div>
<section class="s" style="padding-top:10px"><div class="w"><div class="find">
<div class="search"><span aria-hidden="true">🔍</span><input id="q" type="search" placeholder="Search by cafe name or area" aria-label="Search cafes" autocomplete="off"></div>
<div id="list"><div class="skl"></div><div class="skl"></div></div>
<div class="newbox">Do not see your cafe? It may not have joined ${N} yet. Ask the owner to <a href="/join">sign up</a>.</div></div></div></section>`, {
    desc: `Find a cafe on ${PLATFORM.name} and open its menu.`,
    script: `(async()=>{const list=document.getElementById('list'),q=document.getElementById('q');let cafes=[];const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const draw=()=>{const t=q.value.trim().toLowerCase();const f=cafes.filter(c=>(c.name+' '+c.address).toLowerCase().includes(t));
list.innerHTML=f.length?f.map(c=>'<div class="cafe"><div class="lg">'+(c.logo?'<img src="'+esc(c.logo)+'" alt="">':esc(c.name.charAt(0)))+'</div><div class="in"><h3>'+esc(c.name)+'</h3>'+(c.address?'<div class="ad">📍 '+esc(c.address)+'</div>':'')+'<span class="tag '+(c.is_open?'o':'c')+'">'+(c.is_open?'Taking orders':'Closed right now')+'</span></div><div class="ac"><a class="btn p sm" href="/c/'+esc(c.slug)+'">View menu</a>'+(c.map?'<a class="btn g sm" href="'+esc(c.map)+'" target="_blank" rel="noopener">Directions</a>':'')+'</div></div>').join(''):'<div class="empty">'+(cafes.length?'No cafe matches your search.':'No cafes have joined yet.')+'</div>'};
try{cafes=await (await fetch('/api/cafes')).json()}catch{list.innerHTML='<div class="empty">We could not load the list. Please check your connection and try again.</div>';return}
draw();q.addEventListener('input',draw)})();`,
  });

  // ---------------- sign up (join request, reviewed by the admin)
  page('/join', 'Sign up your cafe', `
<div class="w"><div class="formcard wide" id="fc"><h1>Sign up your cafe</h1><p class="sub">Tell us about your cafe. Our team will review your request and contact you with your cafe ID and password, usually within a day or two.</p>
<form id="jf"><div class="two"><div><label for="cn">Cafe name</label><input id="cn" maxlength="80" required autocomplete="organization"></div>
<div><label for="on">Owner's name</label><input id="on" maxlength="60" required autocomplete="name"></div>
<div><label for="ph">Phone number</label><input id="ph" type="tel" inputmode="tel" maxlength="15" required autocomplete="tel"></div>
<div><label for="em">Email <small>(optional)</small></label><input id="em" type="email" maxlength="120" autocomplete="email"></div>
<div><label for="ct">City</label><input id="ct" maxlength="60" required></div>
<div><label for="ig">Cafe Instagram <small>(optional)</small></label><input id="ig" maxlength="60" placeholder="username" autocapitalize="off"></div></div>
<label for="ad">Cafe address</label><input id="ad" maxlength="200" required placeholder="Shop number, street, area" autocomplete="street-address">
<label for="ms">Anything else you would like us to know? <small>(optional)</small></label><textarea id="ms" rows="3" maxlength="300"></textarea>
<div class="err" id="er"></div><button class="btn p lg full" id="jb" type="submit">Send my request</button></form>
<p class="note" style="text-align:center;margin-top:14px">Already registered? <a href="/login">Log in</a></p></div></div>`, {
    desc: `Register your cafe with ${PLATFORM.name} and let your customers order ahead.`,
    script: `document.getElementById('jf').addEventListener('submit',async(e)=>{e.preventDefault();const er=document.getElementById('er'),b=document.getElementById('jb');er.textContent='';b.disabled=true;b.textContent='Sending…';
const v=(i)=>document.getElementById(i).value;try{const r=await fetch('/api/join',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({cafe_name:v('cn'),owner_name:v('on'),phone:v('ph'),email:v('em'),city:v('ct'),address:v('ad'),instagram:v('ig'),message:v('ms')})});const j=await r.json().catch(()=>({}));
if(!r.ok){er.textContent=j.error||'Something went wrong. Please try again.';b.disabled=false;b.textContent='Send my request';return}
document.getElementById('fc').innerHTML='<div class="ok-box"><div class="big">🎉</div><h1>Request received</h1><p class="sub">Thank you! Our team will review your details and contact you on the phone number you gave. Once your cafe is approved, we will send you your cafe ID and password.</p><a class="btn p" href="/">Back to home</a></div>'}catch{er.textContent='No connection. Please try again.';b.disabled=false;b.textContent='Send my request'}});`,
  });

  // ---------------- log in (cafe owners and the admin use the same page)
  page('/login', 'Log in', `
<div class="w"><div class="formcard"><h1>Welcome back</h1><p class="sub">Cafe owners and the ${N} admin log in here. Enter the ID and password we gave you.</p>
<form id="lf"><label for="id">ID</label><input id="id" autocapitalize="off" autocomplete="username" required placeholder="Your cafe ID, for example cafe-nbl">
<label for="pw">Password</label><div class="pw"><input id="pw" type="password" autocomplete="current-password" required placeholder="Your password"><button type="button" id="sh">Show</button></div>
<div class="err" id="er" role="alert"></div><button class="btn p lg full" id="lb" type="submit">Log in</button></form>
<div class="newbox" id="nb"><b>Have you not registered yet?</b>Sign up now and we will set your cafe up. <a class="btn p sm" style="margin-left:6px" href="/join">Sign up now</a></div>
<p class="note" style="text-align:center;margin-top:14px"><a href="/forgot">Forgot your password?</a></p></div></div>`, {
    desc: `Log in to ${PLATFORM.name}.`,
    script: `const pw=document.getElementById('pw');document.getElementById('sh').onclick=function(){pw.type=pw.type==='password'?'text':'password';this.textContent=pw.type==='password'?'Show':'Hide'};
document.getElementById('lf').addEventListener('submit',async(e)=>{e.preventDefault();const er=document.getElementById('er'),b=document.getElementById('lb'),nb=document.getElementById('nb');er.textContent='';nb.classList.remove('hl');b.disabled=true;b.textContent='Logging in…';
try{const r=await fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:document.getElementById('id').value,password:pw.value})});const j=await r.json().catch(()=>({}));
if(r.ok){location.href=j.redirect;return}
if(r.status===401){er.textContent='That ID or password is not correct. If you have not registered yet, please sign up below.';void nb.offsetWidth;nb.classList.add('hl')}else er.textContent=j.error||'Login failed. Please try again.';}catch{er.textContent='No connection. Please try again.'}b.disabled=false;b.textContent='Log in'});`,
  });

  // ---------------- forgotten password
  page('/forgot', 'Forgot password', `
<div class="w"><div class="formcard" id="fc"><h1>Forgot your password?</h1><p class="sub">Enter your cafe ID and the phone number registered for your cafe. If they match, we will send you a secure link to choose a new password. Nobody else ever sees it.</p>
<form id="ff"><label for="id">Cafe ID</label><input id="id" autocapitalize="off" required placeholder="for example cafe-nbl">
<label for="ph">Registered phone number</label><input id="ph" type="tel" inputmode="tel" maxlength="15" required autocomplete="tel">
<div class="err" id="er" role="alert"></div><button class="btn p lg full" id="fb" type="submit">Send reset link</button></form>
<p class="note" style="text-align:center;margin-top:14px"><a href="/login">Back to log in</a></p></div></div>`, {
    script: `document.getElementById('ff').addEventListener('submit',async(e)=>{e.preventDefault();const er=document.getElementById('er'),b=document.getElementById('fb');er.textContent='';b.disabled=true;b.textContent='Sending…';
try{const r=await fetch('/api/forgot',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:document.getElementById('id').value,phone:document.getElementById('ph').value})});const j=await r.json().catch(()=>({}));
if(!r.ok){er.textContent=j.error||'Something went wrong. Please try again.';b.disabled=false;b.textContent='Send reset link';return}
document.getElementById('fc').innerHTML='<div class="ok-box"><div class="big">📩</div><h1>Request received</h1><p class="sub">'+j.message+'</p><a class="btn p" href="/login">Back to log in</a></div>'}catch{er.textContent='No connection. Please try again.';b.disabled=false;b.textContent='Send reset link'}});`,
  });
  page('/reset', 'Choose a new password', `
<div class="w"><div class="formcard" id="fc"><h1>Choose a new password</h1><p class="sub">Pick a password of 4 to 8 digits that only you know.</p>
<form id="rf"><label for="pw">New password</label><input id="pw" type="password" inputmode="numeric" maxlength="8" autocomplete="new-password" required>
<label for="pw2">Repeat the password</label><input id="pw2" type="password" inputmode="numeric" maxlength="8" autocomplete="new-password" required>
<div class="err" id="er" role="alert"></div><button class="btn p lg full" id="rb" type="submit">Save password</button></form></div></div>`, {
    script: `const tok=new URLSearchParams(location.search).get('token')||'';
document.getElementById('rf').addEventListener('submit',async(e)=>{e.preventDefault();const er=document.getElementById('er'),b=document.getElementById('rb');er.textContent='';
if(document.getElementById('pw').value!==document.getElementById('pw2').value){er.textContent='The two passwords do not match.';return}
b.disabled=true;b.textContent='Saving…';
try{const r=await fetch('/api/reset',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:tok,password:document.getElementById('pw').value})});const j=await r.json().catch(()=>({}));
if(!r.ok){er.textContent=j.error||'Something went wrong.';b.disabled=false;b.textContent='Save password';return}
document.getElementById('fc').innerHTML='<div class="ok-box"><div class="big">✅</div><h1>Password saved</h1><p class="sub">You can now log in with your new password.</p><a class="btn p" href="/login">Log in</a></div>'}catch{er.textContent='No connection. Please try again.';b.disabled=false;b.textContent='Save password'}});`,
  });

  // ---------------- platform Terms and Privacy
  const legal = (title, html) => page(title === 'Terms of use' ? '/legal/terms' : '/legal/privacy', title, `<div class="ph"><div class="w"><h1>${title}</h1></div></div><section class="s" style="padding-top:10px"><div class="w prose">${html}<p class="note">Last updated ${new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}.</p></div></section>`);
  legal('Terms of use', `
<p>These terms cover your use of the ${N} website and the ordering tools we provide to cafes.</p>
<h3>For cafe owners</h3><p>You are responsible for your menu, prices, food quality, hygiene and any licences your cafe needs, and for handing over the orders you accept. Payments go to your own payment-provider account. We provide the software and support on a best-effort basis, and we may pause an account that is misused or when the owner asks us to.</p>
<h3>For customers</h3><p>When you order from a cafe, the cafe is the seller, and its own terms and refund policy apply. You can find them on the cafe's pages.</p>
<h3>Availability</h3><p>We work to keep the service running, but we cannot promise that it will always be available.</p>
<h3>Contact</h3><p>If you have questions about these terms, please visit our <a href="/contact">Contact page</a>.</p>`);
  legal('Privacy policy', `
<p>This policy explains how ${N} handles information.</p>
<h3>Cafe owners</h3><p>When you fill in the sign-up form, we store the details you give (cafe name, your name, phone number, email, city, address, Instagram and message) so that we can contact you and set up your cafe. Your login password is stored only as a secure hash.</p>
<h3>Customers</h3><p>When you order, the cafe receives your name, phone number and order details so that it can prepare and hand over your order. Each cafe sees only its own orders. Payments are handled by the payment provider, and we never see or store your card or UPI details.</p>
<h3>Anonymised statistics</h3><p>We may study order data to understand how cafes are doing and to build better tools. For this we use only anonymised data, from which names, phone numbers and notes have been removed.</p>
<h3>Your choices</h3><p>You can ask us to correct or delete your details through our <a href="/contact">Contact page</a>.</p>`);
};
