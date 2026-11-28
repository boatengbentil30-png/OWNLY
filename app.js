const main = document.querySelector('#main');
const params = new URLSearchParams(location.search);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
const price = cents => new Intl.NumberFormat('en-GH',{style:'currency',currency:'GHS'}).format(cents / 100);
const assetLink = key => '/?asset=' + encodeURIComponent(key);
const link = (label, href) => '<a class="button secondary" href="' + esc(href) + '">' + esc(label) + '</a>';
const heading = (title, label = 'OWNLY') => '<p class="eyebrow">' + esc(label) + '</p><h1>' + esc(title) + '</h1>';
const status = '<p class="status" role="status"></p>';
let session;

async function api(path, data, raw) {
  const response = await fetch(path, data === undefined ? {} : {
    method:'POST',
    headers:{'Content-Type':raw ? 'application/octet-stream' : 'application/json'},
    body:raw ? data : JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
function submit(form, action) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    const message = form.querySelector('[role=status]');
    button.disabled = true;
    if (message) message.textContent = '';
    try { await action(new FormData(form), message); }
    catch (error) { if (message) message.textContent = error.message; else alert(error.message); }
    finally { button.disabled = false; }
  });
}
function loginLink() {
  return '/?view=login&next=' + encodeURIComponent(location.search);
}
function requireAccount() {
  if (session.user) return true;
  main.innerHTML = heading('Sign in to continue') + link('Sign in',loginLink()) + ' ' + link('Create an account','/?view=register&next=' + encodeURIComponent(location.search));
  return false;
}
function cards(assets) {
  if (!assets.length) return '<p class="notice muted">No published photos found.</p>';
  return '<div class="grid">' + assets.map(asset => '<article class="card"><a href="' + assetLink(asset.id) +
    '"><img loading="lazy" src="/api/assets/' + asset.id + '/preview" alt="' + esc(asset.title) + '"><h3>' + esc(asset.title) +
    '</h3></a><div class="split"><a href="/?creator=' + asset.owner + '">' + esc(asset.name) +
    '</a><span>From ' + price(Math.min(asset.personal,asset.commercial)) + '</span></div></article>').join('') + '</div>';
}
async function explore(home) {
  const query = params.get('q') || '';
  const creator = params.get('creator');
  const assets = await api('/api/assets?' + new URLSearchParams(creator ? {creator,q:query} : {q:query}));
  const profile = creator ? await api('/api/creators/' + encodeURIComponent(creator)) : null;
  const title = profile ? profile.name : 'Explore photography';
  main.innerHTML = (home ? '<section class="hero"><p class="eyebrow">The creator ownership platform</p><h1>Your content deserves more than likes.</h1><p>Publish protected previews, share your work, and sell licences to the people who want to use it.</p><div class="row"><a class="button" href="/?view=create">Start earning with your content</a><a class="button secondary" href="/?view=explore">Explore photos</a></div></section>'
    : heading(title,creator ? 'Creator storefront' : 'Marketplace')) +
    (profile ? '<p>' + esc(profile.bio) + '</p>' +
      (session.user?.id === creator ? link('Edit profile','/?view=profile') :
        '<form id="follow" class="narrow"><button>' + (profile.following ? 'Unfollow' : 'Follow creator') + '</button>' + status + '</form>') : '') +
    '<section class="section"><div class="split">' + (home ? '<h2>Recently published</h2>' : '') +
    '<form class="search"><input type="hidden" name="view" value="explore">' +
    (creator ? '<input type="hidden" name="creator" value="' + esc(creator) + '">' : '') +
    '<label>Search photos<input name="q" value="' + esc(query) + '"></label><button>Search</button></form></div><div class="section">' + cards(assets) + '</div></section>';
  const form = main.querySelector('#follow');
  if (form) submit(form, async () => {
    if (!session.user) { location.href = loginLink(); return; }
    await api('/api/creators/' + profile.id + '/follow', {following: !profile.following});
    await explore(false);
  });

}
function auth(register) {
  main.innerHTML = heading(register ? 'Create your account' : 'Welcome back') +
    '<form class="narrow">' + (register ? '<label>Display name<input name="name" required maxlength="60" autocomplete="nickname"></label><label>Account type<select name="kind"><option value="personal">Personal</option><option value="business">Business</option></select></label>' : '') +
    '<label>Email<input name="email" required type="email" autocomplete="email"></label><label>Password<input name="password" type="password" required minlength="12" maxlength="128" autocomplete="' +
    (register ? 'new-password' : 'current-password') + '"></label><button>' + (register ? 'Create account' : 'Sign in') + '</button>' + status +
    '<a href="/?view=' + (register ? 'login' : 'register') + '&next=' + encodeURIComponent(params.get('next') || '') + '">' +
    (register ? 'Already registered? Sign in' : 'Create an account') + '</a></form>';
  submit(main.querySelector('form'), async data => {
    await api(register ? '/api/register' : '/api/login',Object.fromEntries(data));
    const next = params.get('next');
    location.href = next?.startsWith('?') ? '/' + next : '/?view=library';
  });
}
function create() {
  if (!requireAccount()) return;
  main.innerHTML = heading('Publish a photo','Creator studio') +
    '<form class="narrow"><label>Original image<input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required><small>JPEG, PNG or WebP up to 8 MB.</small></label>' +
    '<label>Title<input name="title" required maxlength="100"></label><label>Description<textarea name="description" maxlength="1000"></textarea></label>' +
    '<div class="columns"><label>Personal licence (GHS)<input type="number" min="1" max="10000" step=".01" name="personal" required></label>' +
    '<label>Commercial licence (GHS)<input type="number" min="1" max="10000" step=".01" name="commercial" required></label></div>' +
    '<label class="check"><input type="checkbox" name="rights" value="yes" required>I own this photo or have permission to license it, and have the necessary consent from anyone depicted.</label>' +
    '<label>Visibility<select name="visibility"><option value="draft">Draft</option><option value="private">Private</option><option value="unlisted">Unlisted</option><option value="public">Public</option></select></label>' +
    '<button>Register photo</button>' + status + '</form>';
  submit(main.querySelector('form'),async(data,message) => {
    message.textContent = 'Processing your protected preview…';
    const photo = data.get('photo');
    for (const key of ['personal','commercial']) data.set(key,Math.round(Number(data.get(key))*100));
    data.delete('photo');
    const result = await api('/api/assets?' + new URLSearchParams(data),photo,true);
    location.href = assetLink(result.id);
  });
}
async function detail() {
  const asset = await api('/api/assets/' + encodeURIComponent(params.get('asset')));
  main.innerHTML = heading(asset.title,'Protected photo') +
    '<div class="columns"><div><img class="preview" alt="' + esc(asset.title) + '" src="/api/assets/' + asset.id +
    '/preview"><p class="section">' + esc(asset.description) + '</p><a href="/?creator=' + asset.owner +
    '">' + esc(asset.name) + '</a></div><div><article class="card padded"><h2>Content passport</h2><p class="eyebrow">' +
    esc(asset.claim) + ' · ' + asset.likes + ' likes</p><p class="digest">' + esc(asset.passport) + '</p><small>SHA-256</small><p class="digest">' + esc(asset.hash) +
    '</p><p class="muted">Registered ' + esc(asset.created.slice(0,10)) + '. Registration records a creator claim.</p>' +
    '<div class="row"><button id="share">Copy purchase link</button><a class="button secondary" download="ownly-preview.jpg" href="/api/assets/' + asset.id +
    '/preview">Save preview</a></div><p class="status" id="share-message" role="status"></p></article>' +
    '<form id="checkout"><h2>Choose a licence</h2><p>' + esc(asset.terms.personal) + '</p><p>' + esc(asset.terms.commercial) +
    '</p><label>Licence<select name="kind"><option value="personal">Personal · ' + price(asset.personal) +
    '</option><option value="commercial">Commercial · ' + price(asset.commercial) + '</option></select></label>' +
    (session.checkout ? '<button>Continue to sandbox checkout</button>' : '<p class="notice">Sandbox checkout is awaiting configuration.</p>') + status + '</form>' +
    '<details class="section"><summary>Report this photo</summary><form id="report"><label>Reason<textarea name="reason" required maxlength="1000"></textarea></label><button>Submit report</button>' + status + '</form></details></div></div>';
  const owner = asset.owner === session.user?.id;
  const shared = ['public','unlisted'].includes(asset.visibility);
  const passport = main.querySelector('.card');
  if (owner) {
    const options = ['draft','private','unlisted','public'].map(value =>
      '<option' + (value === asset.visibility ? ' selected' : '') + '>' + value + '</option>').join('');
    passport.insertAdjacentHTML('beforeend','<form id="visibility"><label>Visibility<select name="visibility">' +
      options + '</select></label><button>Save visibility</button>' + status + '</form>');
    submit(main.querySelector('#visibility'), async(data) => {
      await api('/api/assets/' + asset.id + '/visibility',{visibility:data.get('visibility')});
      await detail();
    });
  }
  if (shared && session.user) {
    for (const kind of ['like','save']) {
      const active = asset.reactions.includes(kind);
      const button = document.createElement('button');
      button.textContent = kind === 'like' ? (active ? 'Unlike' : 'Like') : (active ? 'Remove saved photo' : 'Save photo');
      button.addEventListener('click', async () => {
        button.disabled = true;
        try { await api('/api/assets/' + asset.id + '/reaction',{kind,active:!active}); await detail(); }
        catch(error) { main.querySelector('#share-message').textContent = error.message; button.disabled = false; }
      });
      passport.querySelector('.row').append(button);
    }
  }
  if (!shared) {
    main.querySelector('#share').remove();
    main.querySelector('#checkout').remove();
    main.querySelector('#report').closest('details').remove();
    return;
  }
  main.querySelector('#share').onclick = async () => {
    const shareMessage = main.querySelector('#share-message');
    try { await navigator.clipboard.writeText(location.origin + assetLink(asset.id)); shareMessage.textContent = 'Purchase link copied.'; }
    catch { shareMessage.textContent = location.origin + assetLink(asset.id); }
  };
  if (session.checkout) submit(main.querySelector('#checkout'),async data => {
    if (!session.user) { location.href = loginLink(); return; }
    const result = await api('/api/assets/' + asset.id + '/checkout',{kind:data.get('kind')});
    location.href = result.checkout;
  });
  submit(main.querySelector('#report'),async(data,message) => {
    if (!session.user) { location.href = loginLink(); return; }
    await api('/api/assets/' + asset.id + '/report',{reason:data.get('reason')});
    message.textContent = 'Report submitted.';
  });
}
async function library() {
  if (!requireAccount()) return;
  const reference = params.get('order');
  let notice = '';
  if (reference) {
    try {
      const verification = await api('/api/orders/' + encodeURIComponent(reference) + '/verify',{});
      notice = verification.paid ? 'Sandbox payment verified.' : 'Payment verification is pending.';
    } catch (error) { notice = error.message; }
  }
  const {vault,purchases,earnings} = await api('/api/library');
  main.innerHTML = heading('Your library', session.user.kind + ' account') + link('Check photo reuse','/?view=reuse') + (notice ? '<p class="notice" role="status">' + esc(notice) + '</p>' : '') +
    '<div class="grid"><section class="card"><h2>My assets</h2>' +
    vault.map(asset => '<div class="item">' + (asset.hidden ? esc(asset.title) + ' · Hidden' : '<a href="' + assetLink(asset.id) + '">' + esc(asset.title) + '</a> · ' + esc(asset.visibility)) + '</div>').join('') +
    link('Publish a photo','/?view=create') + '</section><section class="card"><h2>Purchases</h2>' +
    (purchases.map(order => '<div class="item"><strong>' + esc(order.title) + '</strong><p>' + esc(order.kind) + ' · ' + price(order.amount) + '</p><div class="row">' +
    (order.paid ? link('Licence','/api/orders/' + order.id + '/licence') + (order.hidden ? '<span>Download unavailable</span>' : link('Download','/api/orders/' + order.id + '/download'))
      : link('Check payment','/?order=' + order.id)) + '</div></div>').join('') || '<p class="muted">Your licensed files will appear here.</p>') +
    '</section><section class="card"><h2>Sandbox earnings</h2><p>' + price(earnings.reduce((sum,entry) => sum + entry.amount,0)) +
    '</p>' + earnings.map(entry => '<div class="item split"><span>' + esc(entry.title) + '</span><strong>' + price(entry.amount) + '</strong></div>').join('') + '</section></div>';
}
function reuse() {
  if (!requireAccount()) return;
  main.innerHTML = heading('Check photo reuse') +
    '<p class="muted">Compare a photo with public OWNLY listings from other accounts. Matches show that the file bytes are identical. Review the listing and any permissions before drawing conclusions.</p>' +
    '<form class="narrow padded"><label>Choose a photo<input type="file" name="photo" accept="image/*" required></label><button>Check for exact matches</button>' +
    status + '</form><div id="matches" aria-live="polite"></div>';
  submit(main.querySelector('form'), async (data,message) => {
    const matches = main.querySelector('#matches');
    matches.textContent = '';
    const photo = data.get('photo');
    if (photo.size > 8 * 1024 * 1024) throw Error('Choose a photo up to 8 MB.');
    const bytes = await crypto.subtle.digest('SHA-256', await photo.arrayBuffer());
    const fingerprint = Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2,'0')).join('');
    const results = await api('/api/reuse-check', {fingerprint});
    if (!results.length) { message.textContent = 'No exact matches found in public OWNLY listings.'; return; }
    message.textContent = 'Exact matches from other accounts';
    matches.innerHTML = cards(results);
  });
}
async function moderation() {
  const reports = await api('/api/moderation');
  main.innerHTML = heading('Moderation') + (reports.map(report =>
    '<form class="narrow padded" data-id="' + report.id + '"><strong>' + esc(report.title) + '</strong><p>' + esc(report.reason) + '</p>' +
    (report.resolved ? '<small>Resolved</small>' : '<label>Action<select name="action"><option value="dismiss">Dismiss report</option><option value="hide">Hide photo</option></select></label><button>Resolve report</button>' + status) +
    '</form>').join('') || '<p class="notice">No reports in the queue.</p>');
  for (const form of main.querySelectorAll('form:has(button)')) submit(form,async data => {
    await api('/api/moderation',{id:form.dataset.id,action:data.get('action')});
    await moderation();
  });
}
async function discovery() {
  const creators = await api('/api/creators');
  main.innerHTML = heading('Discover creators') +
    (creators.length ? '<div class="grid">' + creators.map(creator =>
      '<article class="card"><h2><a href="/?creator=' + creator.id + '">' + esc(creator.name) +
      '</a></h2><p>' + esc(creator.bio) + '</p><p>' + creator.assets + ' published</p></article>').join('') + '</div>'
      : '<p class="notice">Creators appear here after publishing their first photo.</p>');
}
async function feed() {
  if (!requireAccount()) return;
  const assets = await api('/api/feed');
  main.innerHTML = heading('Following') + (assets.length ? cards(assets) :
    '<p class="notice">Follow creators to see their published photos here.</p>') + link('Discover creators','/?view=creators');
}
async function profileSettings() {
  if (!requireAccount()) return;
  const profile = await api('/api/creators/' + session.user.id);
  main.innerHTML = heading('Edit profile') + '<form class="narrow"><label>Display name<input name="name" required maxlength="60" value="' +
    esc(profile.name) + '"></label><label>Bio<textarea name="bio" maxlength="500">' + esc(profile.bio) +
    '</textarea></label><button>Save profile</button>' + status + '</form>';
  submit(main.querySelector('form'), async (data,message) => {
    await api('/api/profile',Object.fromEntries(data));
    message.textContent = 'Profile saved.';
  });
}
async function staffPage(finance) {
  const data = await api(finance ? '/api/finance/commissions' : '/api/admin/overview');
  main.innerHTML = heading(finance ? 'Sandbox commissions' : 'Admin overview') + (finance ?
    (data.map(entry => '<p class="item">' + esc(entry.purchase) + ' · ' + price(entry.amount) + '</p>').join('') ||
      '<p class="notice">No sandbox commission entries.</p>') :
    '<p>Accounts: ' + data.accounts + '</p><p>Published photos: ' + data.published + '</p><p>Open reports: ' + data.openReports + '</p>');
}
async function savedPhotos() {
  if (!requireAccount()) return;
  main.innerHTML = heading('Saved photos') + cards(await api('/api/saved'));
}
async function adminDetail(section) {
  const data = await api('/api/admin/' + section);
  main.innerHTML = section === 'health' ? heading('System health') +
    '<p>Database: ' + esc(data.database) + '</p><p>Uptime: ' + esc(data.uptimeSeconds) +
    ' seconds</p><p>Sandbox checkout: ' + (data.checkoutConfigured ? 'Configured' : 'Disabled') + '</p>' :
    heading('Moderation audit log') + (data.map(entry => '<p class="item">' + esc(entry.created) + ' · ' +
    esc(entry.action) + ' · ' + esc(entry.title) + '</p>').join('') || '<p class="notice">No moderation actions recorded.</p>');
}
async function start() {
  session = await api('/api/session');
  const account = document.querySelector('#account');
  const roles = session.roles || [];
  const canModerate = roles.includes('ADMIN') || roles.includes('MODERATOR');
  const canFinance = roles.includes('ADMIN') || roles.includes('FINANCE_ADMIN');
  document.querySelector('header nav').insertAdjacentHTML('beforeend','<a href="/?view=creators">Creators</a>');
  account.innerHTML = session.user
    ? '<details class="account-menu"><summary>Account</summary><div class="row">' + link('Following','/?view=feed') +
      link('Edit profile','/?view=profile') + link('Saved photos','/?view=saved') + link('Check reuse','/?view=reuse') +
      (canModerate ? link('Moderation','/?view=moderation') : '') +
      (canFinance ? link('Commissions','/?view=finance') : '') +
      (roles.includes('ADMIN') ? link('Admin overview','/?view=admin') + link('System health','/?view=health') + link('Audit log','/?view=audit') : '') +
      '<button class="secondary" id="logout">Sign out</button></div></details>'
    : link('Sign in',loginLink());
  account.querySelector('#logout')?.addEventListener('click',async () => { await api('/api/logout',{}); location.href='/'; });
  if (params.has('asset')) return detail();
  if (params.has('order')) return library();
  switch (params.get('view')) {
    case 'creators': return discovery();
    case 'saved': return savedPhotos();
    case 'audit': return adminDetail('audit');
    case 'health': return adminDetail('health');
    case 'feed': return feed();
    case 'profile': return profileSettings();
    case 'admin': return staffPage(false);
    case 'finance': return staffPage(true);
    case 'explore': return explore(false);
    case 'login': return auth(false);
    case 'register': return auth(true);
    case 'create': return create();
    case 'library': return library();
    case 'reuse': return reuse();
    case 'moderation': return moderation();
    default: return explore(!params.has('creator'));
  }
}
start().catch(error => { main.innerHTML = '<p class="notice" role="alert">' + esc(error.message) + '</p>'; });

