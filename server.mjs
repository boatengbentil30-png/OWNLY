import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const root = process.env.DATA_DIR || 'data';
mkdirSync(root, { recursive: true });
const db = new DatabaseSync(join(root, 'ownly.sqlite'));
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,user TEXT REFERENCES users(id),expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,owner TEXT REFERENCES users(id),title TEXT NOT NULL,description TEXT NOT NULL,hash TEXT NOT NULL,format TEXT NOT NULL,original BLOB NOT NULL,preview BLOB NOT NULL,personal INTEGER NOT NULL,commercial INTEGER NOT NULL,created TEXT NOT NULL,hidden INTEGER NOT NULL DEFAULT 0,UNIQUE(owner,hash));
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,buyer TEXT REFERENCES users(id),asset TEXT REFERENCES assets(id),kind TEXT NOT NULL,terms TEXT NOT NULL,amount INTEGER NOT NULL,fee INTEGER NOT NULL,payment TEXT UNIQUE,paid TEXT);
CREATE TABLE IF NOT EXISTS ledger(purchase TEXT REFERENCES orders(id),account TEXT NOT NULL,user TEXT REFERENCES users(id),amount INTEGER NOT NULL,PRIMARY KEY(purchase,account));
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,asset TEXT REFERENCES assets(id),reporter TEXT REFERENCES users(id),reason TEXT NOT NULL,resolved INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS moderation(id TEXT PRIMARY KEY,report TEXT REFERENCES reports(id),actor TEXT REFERENCES users(id),action TEXT NOT NULL,created TEXT NOT NULL);
`);
if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'kind')) {
  db.exec("ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'personal' CHECK(kind IN ('personal','business'))");
}
if (!db.prepare('PRAGMA table_info(assets)').all().some(column => column.name === 'visibility')) {
  db.exec("ALTER TABLE assets ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','unlisted','private','draft'))");
}
db.exec(`CREATE TABLE IF NOT EXISTS reactions (
  asset TEXT NOT NULL REFERENCES assets(id), actor TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN ('like','save')), PRIMARY KEY(asset, actor, kind)
);
CREATE INDEX IF NOT EXISTS reactions_actor ON reactions(actor, kind);
`);
const visibilities = ['public','unlisted','private','draft'];
db.exec('CREATE INDEX IF NOT EXISTS assets_hash_visibility ON assets(hash,hidden)');
db.exec(`
  CREATE TABLE IF NOT EXISTS profiles(user_id TEXT PRIMARY KEY REFERENCES users(id), bio TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS follows(follower TEXT REFERENCES users(id), creator TEXT REFERENCES users(id), PRIMARY KEY(follower, creator));
  CREATE INDEX IF NOT EXISTS follows_creator ON follows(creator);
`);
const get = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
const id = () => randomBytes(16).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const origin = new URL(process.env.PUBLIC_ORIGIN || 'http://localhost:3000').origin;
const secret = process.env.PAYSTACK_SECRET_KEY || '';
if (secret && !secret.startsWith('sk_test_')) throw Error('OWNLY requires a Paystack test key');
const terms = {
  personal: 'Version 1. Perpetual personal and private use by the buyer. Public reposting, commercial use and resale are prohibited.',
  commercial: 'Version 1. Perpetual non-exclusive use by the buyer in its own marketing. Credit the creator. Redistribution as stock and resale are prohibited.'
};
const metadata = 'a.id,a.owner,a.title,a.description,a.hash,a.personal,a.commercial,a.created,u.name,a.visibility';
const fail = (status, message) => { throw Object.assign(Error(message), { status }); };
const requireUser = user => user || fail(401, 'Sign in to continue.');
const configuredIds = value => new Set((value || '').split(',').map(id => id.trim()).filter(Boolean));
const staff = {
  ADMIN: configuredIds(process.env.ADMIN_USER_IDS || process.env.ADMIN_USER_ID),
  MODERATOR: configuredIds(process.env.MODERATOR_USER_IDS),
  FINANCE_ADMIN: configuredIds(process.env.FINANCE_ADMIN_USER_IDS)
};
function rolesFor(user) {
  if (!user) return [];
  const roles = ['CREATOR', 'BUYER'];
  if (user.kind === 'business') roles.push('BUSINESS');
  for (const [role, members] of Object.entries(staff)) if (members.has(user.id)) roles.push(role);
  return roles;
}
function requireRole(user, ...allowed) {
  requireUser(user);
  if (!rolesFor(user).some(role => allowed.includes(role))) fail(403, 'You do not have access to this area.');
}
const limit = 8 * 1024 * 1024;
const attempts = new Map();
const attempt = (key, max) => {
  const time = Date.now();
  let entry = attempts.get(key);
  if (!entry || entry.until < time) {
    entry = { until: time + 600000, count: 0 };
    attempts.set(key, entry);
  }
  if (++entry.count > max) fail(429, 'Try again in a few minutes.');
};
setInterval(() => {
  for (const [key, entry] of attempts) if (entry.until < Date.now()) attempts.delete(key);
  run('DELETE FROM sessions WHERE expires<?', Date.now());
}, 600000).unref();

async function body(req, max = 32768) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > max) fail(413, 'Upload exceeds the size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function parse(bytes) {
  try { return JSON.parse(bytes); } catch { fail(400, 'Invalid JSON.'); }
}
const field = (value, size) => typeof value === 'string' ? value.trim().slice(0, size) : '';
function send(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
function binary(res, bytes, type, disposition) {
  res.setHeader('Content-Type', type);
  if (disposition) res.setHeader('Content-Disposition', disposition);
  res.end(bytes);
}
function cookie(res, session = '') {
  res.setHeader('Set-Cookie', `ownly=${session}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${session ? 604800 : 0}${origin.startsWith('https:') ? '; Secure' : ''}`);
}
async function provider(path, payload) {
  if (!secret) fail(503, 'Paystack sandbox is awaiting configuration.');
  const response = await fetch('https://api.paystack.co' + path, {
    method: payload ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
    body: payload && JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json();
  if (!response.ok || !result.status) fail(502, 'Paystack could not complete the request.');
  return result.data;
}
async function verify(reference) {
  const order = get('SELECT o.*,a.owner FROM orders o JOIN assets a ON a.id=o.asset WHERE o.id=?', reference);
  if (!order) fail(404, 'Order unavailable.');
  if (order.paid) return true;
  const payment = await provider('/transaction/verify/' + reference);
  if (payment.status !== 'success') return false;
  if (payment.reference !== reference || payment.amount !== order.amount || payment.currency !== 'GHS'
      || payment.domain !== 'test' || !Number.isSafeInteger(payment.id)) fail(409, 'Payment does not match this order.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run('UPDATE orders SET paid=?,payment=? WHERE id=? AND paid IS NULL', now(), String(payment.id), reference);
    if (result.changes) {
      run('INSERT INTO ledger VALUES(?,?,?,?)', reference, 'sandbox_clearing', null, -order.amount);
      run('INSERT INTO ledger VALUES(?,?,?,?)', reference, 'platform_commission', null, order.fee);
      run('INSERT INTO ledger VALUES(?,?,?,?)', reference, 'creator_earnings', order.owner, order.amount - order.fee);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return true;
}

async function handler(req, res) {
  const url = new URL(req.url, origin);
  const path = url.pathname;
  const method = req.method;
  const session = req.headers.cookie?.match(/(?:^|; )ownly=([a-f0-9]{32})(?:;|$)/)?.[1];
  const user = session && get('SELECT u.id,u.name,u.email,u.kind FROM users u JOIN sessions s ON s.user=u.id WHERE s.id=? AND s.expires>?', hash(session), Date.now());

  if (path === '/api/webhooks/paystack' && method === 'POST') {
    if (!secret) fail(503, 'Sandbox unavailable.');
    const raw = await body(req);
    const sig = req.headers['x-paystack-signature'] || '';
    const expected = createHmac('sha512', secret).update(raw).digest();
    if (!/^[a-f0-9]{128}$/.test(sig) || !timingSafeEqual(expected, Buffer.from(sig, 'hex'))) fail(401, 'Invalid signature.');
    const event = parse(raw);
    if (event.event === 'charge.success' && /^[a-f0-9]{32}$/.test(event.data?.reference)
        && get('SELECT id FROM orders WHERE id=?', event.data.reference)
        && !await verify(event.data.reference)) fail(503, 'Payment verification pending.');
    return send(res, { received: true });
  }

  if (method === 'POST' && req.headers.origin !== origin) fail(403, 'Invalid request origin.');
  if (path === '/api/session' && method === 'GET') return send(res, { user: user || null, checkout: !!secret, roles: rolesFor(user) });
  if (['/api/register', '/api/login'].includes(path) && method === 'POST') {
    attempt('auth:' + req.socket.remoteAddress, 25);
    const data = parse(await body(req));
    const email = field(data.email, 254).toLowerCase();
    const password = data.password;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 12 || password.length > 128)
      fail(400, 'Enter a valid email and a password of 12â€“128 characters.');
    let account = get('SELECT * FROM users WHERE email=?', email);
    if (path.endsWith('register')) {
      const name = field(data.name, 60);
      if (!name) fail(400, 'Enter your display name.');
      if (account) fail(409, 'This email already has an account.');
      const kind = data.kind ?? 'personal';
      if (!['personal','business'].includes(kind)) fail(400, 'Select a valid account type.');
      const salt = id();
      account = { id: id(), name, email };
      run('INSERT INTO users(id,email,name,password,kind) VALUES(?,?,?,?,?)', account.id, email, name, salt + ':' + scryptSync(password, salt, 64).toString('hex'), kind);
    } else {
      const [salt, stored] = (account?.password || 'invalid:' + '0'.repeat(128)).split(':');
      if (!timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(stored, 'hex')) || !account) fail(401, 'Invalid credentials.');
    }
    if (session) run('DELETE FROM sessions WHERE id=?', hash(session));
    const key = id();
    run('INSERT INTO sessions VALUES(?,?,?)', hash(key), account.id, Date.now() + 604800000);
    cookie(res, key);
    return send(res, { id: account.id });
  }

  if (method === 'POST' && path === '/api/logout') {
    if (session) run('DELETE FROM sessions WHERE id=?', hash(session));
    cookie(res);
    return send(res, {});
  }

  if (path === '/api/profile' && method === 'POST') {
    requireUser(user);
    const data = parse(await body(req));
    const name = field(data.name, 60);
    const bio = field(data.bio, 500);
    if (!name) fail(400, 'Enter a display name.');
    db.exec('BEGIN IMMEDIATE');
    try {
      run('UPDATE users SET name=? WHERE id=?', name, user.id);
      run('INSERT INTO profiles VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET bio=excluded.bio', user.id, bio);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return send(res, { name, bio });
  }
  if (path === '/api/creators' && method === 'GET') {
    return send(res, all(`SELECT u.id,u.name,p.bio,COUNT(a.id) AS assets FROM users u
      JOIN assets a ON a.owner=u.id AND a.hidden=0 AND a.visibility='public' LEFT JOIN profiles p ON p.user_id=u.id
      GROUP BY u.id ORDER BY MAX(a.created) DESC LIMIT 60`));
  }
  const creatorPath = /^\/api\/creators\/([a-f0-9]{32})(?:\/(follow))?$/.exec(path);
  if (creatorPath) {
    const [, creatorId, action] = creatorPath;
    const profile = get(`SELECT u.id,u.name,p.bio FROM users u LEFT JOIN profiles p ON p.user_id=u.id
      WHERE u.id=? AND (u.id=? OR EXISTS(SELECT 1 FROM assets a WHERE a.owner=u.id AND a.hidden=0 AND a.visibility='public'))`, creatorId, user?.id ?? null);
    if (!profile) fail(404, 'Creator unavailable.');
    if (!action && method === 'GET') return send(res, {
      ...profile,
      following: !!user && !!get('SELECT 1 FROM follows WHERE follower=? AND creator=?', user.id, creatorId)
    });
    if (action === 'follow' && method === 'POST') {
      requireRole(user, 'BUYER');
      attempt('follow:' + user.id, 60);
      if (user.id === creatorId) fail(400, 'You cannot follow your own profile.');
      const { following } = parse(await body(req));
      if (typeof following !== 'boolean') fail(400, 'Choose whether to follow.');
      if (following) run('INSERT OR IGNORE INTO follows VALUES(?,?)', user.id, creatorId);
      else run('DELETE FROM follows WHERE follower=? AND creator=?', user.id, creatorId);
      return send(res, { following });
    }
  }
  if (path === '/api/feed' && method === 'GET') {
    requireRole(user, 'BUYER');
    return send(res, all(`SELECT ${metadata} FROM assets a JOIN users u ON u.id=a.owner
      JOIN follows f ON f.creator=a.owner WHERE f.follower=? AND a.hidden=0 AND a.visibility='public' ORDER BY a.created DESC LIMIT 60`, user.id));
  }
  if (path === '/api/admin/overview' && method === 'GET') {
    requireRole(user, 'ADMIN');
    return send(res, {
      accounts: get('SELECT COUNT(*) AS total FROM users').total,
      published: get("SELECT COUNT(*) AS total FROM assets WHERE hidden=0 AND visibility='public'").total,
      openReports: get('SELECT COUNT(*) AS total FROM reports WHERE resolved=0').total
    });
  }
  if (path === '/api/saved' && method === 'GET') {
    requireUser(user);
    return send(res, all(`SELECT ${metadata} FROM reactions r JOIN assets a ON a.id=r.asset
      JOIN users u ON u.id=a.owner WHERE r.actor=? AND r.kind='save' AND a.hidden=0
      AND a.visibility IN ('public','unlisted') ORDER BY a.created DESC LIMIT 60`, user.id));
  }
  if (path === '/api/admin/audit' && method === 'GET') {
    requireRole(user, 'ADMIN');
    return send(res, all('SELECT m.action,m.created,m.report,a.title FROM moderation m JOIN reports r ON r.id=m.report JOIN assets a ON a.id=r.asset ORDER BY m.created DESC LIMIT 100'));
  }
  if (path === '/api/admin/health' && method === 'GET') {
    requireRole(user, 'ADMIN');
    get('SELECT 1');
    return send(res,{ database: 'Reachable', uptimeSeconds: Math.floor(process.uptime()), checkoutConfigured: !!secret });
  }
  if (path === '/api/finance/commissions' && method === 'GET') {
    requireRole(user, 'FINANCE_ADMIN', 'ADMIN');
    return send(res, all(`SELECT l.purchase,l.amount,o.paid FROM ledger l JOIN orders o ON o.id=l.purchase
      WHERE l.account='platform_commission' ORDER BY o.paid DESC LIMIT 100`));
  }
  if (method === 'GET' && path === '/api/assets') {
    const creator = url.searchParams.get('creator');
    const query = field(url.searchParams.get('q'), 100);
    return send(res, all(`SELECT ${metadata} FROM assets a JOIN users u ON u.id=a.owner
      WHERE a.hidden=0 AND a.visibility='public' AND (? IS NULL OR a.owner=?) AND instr(lower(a.title || ' ' || a.description), lower(?))>0
      ORDER BY a.created DESC LIMIT 60`, creator, creator, query));
  }
  if (method === 'POST' && path === '/api/assets') {
    requireUser(user);
    attempt('upload:' + user.id, 12);
    if (get('SELECT COUNT(*) AS count FROM assets WHERE owner=?', user.id).count >= 30) fail(409, 'Vault limit reached.');
    const visibility = url.searchParams.get('visibility') ?? 'public';
    if (!visibilities.includes(visibility)) fail(400, 'Choose a visibility.');
    const title = field(url.searchParams.get('title'), 100);
    const description = field(url.searchParams.get('description'), 1000);
    const personal = Number(url.searchParams.get('personal'));
    const commercial = Number(url.searchParams.get('commercial'));
    if (!title || url.searchParams.get('rights') !== 'yes' || [personal, commercial].some(n => !Number.isSafeInteger(n) || n < 100 || n > 1000000))
      fail(400, 'Supply a title, rights confirmation and valid prices.');
    const raw = await body(req, limit);
    const digest = hash(raw);
    if (get('SELECT id FROM assets WHERE owner=? AND hash=?', user.id, digest)) fail(409, 'You have already registered these file bytes.');
    const pipeline = sharp(raw, { limitInputPixels: 25000000, failOn: 'warning' });
    let format, preview;
    try {
      const info = await pipeline.metadata();
      format = info.format;
      if (!['jpeg','png','webp'].includes(format) || (info.pages || 1) > 1) fail(400, 'Choose a still JPEG, PNG or WebP.');
      const {data,info: resized} = await pipeline.rotate().resize({width:960,height:960,fit:'inside',withoutEnlargement:true}).flatten()
        .jpeg().toBuffer({resolveWithObject:true});
      const width = resized.width;
      const height = resized.height;
      const mark = Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
        <text x="50%" y="50%" text-anchor="middle" fill="white" stroke="#183125" stroke-width="1" paint-order="stroke" font-family="sans-serif" font-weight="bold" font-size="${Math.max(8, Math.round(width / 8))}" opacity=".65">OWNLY</text></svg>`);
      preview = await sharp(data).composite([{input:mark}]).jpeg({quality:75}).toBuffer();
    } catch (error) { if (error.status) throw error; fail(400, 'The image could not be processed.'); }
    const asset = id();
    run('INSERT INTO assets(id,owner,title,description,hash,format,original,preview,personal,commercial,created,visibility) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', asset, user.id, title, description, digest, format, raw, preview, personal, commercial, now(), visibility);
    return send(res, { id: asset }, 201);
  }
  const assetPath = /^\/api\/assets\/([a-f0-9]{32})(?:\/(preview|report|checkout|visibility|reaction))?$/.exec(path);
  if (assetPath) {
    const [, assetId, action] = assetPath;
    const asset = get(`SELECT ${metadata},a.hidden FROM assets a JOIN users u ON u.id=a.owner WHERE a.id=?`, assetId);
    const owner = !!asset && asset.owner === user?.id;
    if (!asset || asset.hidden || (!owner && !['public','unlisted'].includes(asset.visibility))) fail(404, 'Asset unavailable.');
    if (method === 'POST' && action === 'visibility') {
      requireUser(user);
      if (!owner) fail(403, 'Only the creator can manage visibility.');
      const {visibility} = parse(await body(req));
      if (!visibilities.includes(visibility)) fail(400, 'Choose a visibility.');
      run('UPDATE assets SET visibility=? WHERE id=? AND owner=?', visibility, assetId, user.id);
      return send(res, {visibility});
    }
    if (method === 'POST' && action === 'reaction') {
      requireUser(user);
      if (!['public','unlisted'].includes(asset.visibility)) fail(409, 'Publish this photo first.');
      attempt('reaction:' + user.id, 60);
      const {kind, active} = parse(await body(req));
      if (!['like','save'].includes(kind) || typeof active !== 'boolean') fail(400, 'Invalid reaction.');
      if (active) run('INSERT OR IGNORE INTO reactions VALUES(?,?,?)',assetId,user.id,kind);
      else run('DELETE FROM reactions WHERE asset=? AND actor=? AND kind=?',assetId,user.id,kind);
      return send(res, {active});
    }

    if (method === 'GET' && !action) return send(res, { ...asset, terms, passport: 'OWN-' + asset.id.toUpperCase(), claim: 'Claim registered',
      likes: get("SELECT COUNT(*) AS total FROM reactions WHERE asset=? AND kind='like'",assetId).total,
      reactions: user ? all('SELECT kind FROM reactions WHERE asset=? AND actor=?',assetId,user.id).map(row=>row.kind) : []
     });
    if (method === 'GET' && action === 'preview') return binary(res, get('SELECT preview FROM assets WHERE id=?', assetId).preview, 'image/jpeg');
    if (method === 'POST' && action === 'report') {
      requireUser(user);
      attempt('report:' + user.id, 12);
      const reason = field(parse(await body(req)).reason, 1000);
      if (!reason) fail(400, 'Enter a reason.');
      run('INSERT INTO reports VALUES(?,?,?,?,0)', id(), assetId, user.id, reason);
      return send(res, { reported: true }, 201);
    }
    if (method === 'POST' && action === 'checkout') {
      requireUser(user);
      if (!['public','unlisted'].includes(asset.visibility)) fail(409, 'Publish this photo first.');
      if (!secret) fail(503, 'Paystack sandbox is awaiting configuration.');
      if (user.id === asset.owner) fail(400, 'Choose an asset from another creator.');
      attempt('checkout:' + user.id, 20);
      const kind = parse(await body(req)).kind;
      if (!Object.hasOwn(terms, kind)) fail(400, 'Select a licence.');
      const order = id();
      const amount = asset[kind];
      run('INSERT INTO orders VALUES(?,?,?,?,?,?,?,NULL,NULL)', order, user.id, assetId, kind, terms[kind], amount, Math.floor((amount * 15 + 50) / 100));
      const payment = await provider('/transaction/initialize', {
        email: user.email, amount: String(amount), currency: 'GHS', reference: order,
        callback_url: origin + '/?order=' + order, channels: ['card', 'mobile_money']
      });
      if (payment.reference !== order || new URL(payment.authorization_url).origin !== 'https://checkout.paystack.com') fail(502, 'Invalid checkout response.');
      return send(res, { checkout: payment.authorization_url });
    }
  }
  if (method === 'POST' && path === '/api/reuse-check') {
    requireUser(user);
    attempt('reuse:' + user.id, 20);
    const { fingerprint } = parse(await body(req));
    if (typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint)) fail(400, 'Invalid SHA-256 fingerprint.');
    return send(res, all(`SELECT ${metadata} FROM assets a JOIN users u ON u.id=a.owner
      WHERE a.hash=? AND a.hidden=0 AND a.visibility='public' AND a.owner<>? ORDER BY a.created DESC LIMIT 60`, fingerprint, user.id));
  }
  if (method === 'GET' && path === '/api/library') {
    requireUser(user);
    return send(res, {
      vault: all('SELECT id,title,created,hidden,visibility FROM assets WHERE owner=? ORDER BY created DESC', user.id),
      purchases: all('SELECT o.id,o.kind,o.terms,o.amount,o.paid,a.title,a.hidden FROM orders o JOIN assets a ON a.id=o.asset WHERE o.buyer=? ORDER BY o.rowid DESC LIMIT 100', user.id),
      earnings: all('SELECT l.purchase,l.amount,o.paid,a.title FROM ledger l JOIN orders o ON o.id=l.purchase JOIN assets a ON a.id=o.asset WHERE l.user=? ORDER BY o.paid DESC', user.id)
    });
  }
  const orderPath = /^\/api\/orders\/([a-f0-9]{32})\/(verify|download|licence)$/.exec(path);
  if (orderPath) {
    requireUser(user);
    const [, reference, action] = orderPath;
    const order = get('SELECT o.*,a.hidden,a.title FROM orders o JOIN assets a ON a.id=o.asset WHERE o.id=? AND o.buyer=?', reference, user.id);
    if (!order) fail(404, 'Purchase unavailable.');
    if (method === 'POST' && action === 'verify') {
      attempt('verify:' + user.id, 60);
      return send(res, { paid: await verify(reference) });
    }
    if (method === 'GET' && order.paid && action === 'licence') {
      return binary(res, `OWNLY SANDBOX LICENCE\nReference: ${order.id}\nAsset: ${order.title}\nBuyer: ${user.id}\nIssued: ${order.paid}\nTerms: ${order.terms}\nAmount: GHS ${(order.amount / 100).toFixed(2)} (test)\n`, 'text/plain; charset=utf-8', 'attachment; filename="ownly-licence.txt"');
    }
    if (method === 'GET' && order.paid && !order.hidden && action === 'download') {
      const file = get('SELECT original,format FROM assets WHERE id=?', order.asset);
      return binary(res, file.original, 'application/octet-stream', `attachment; filename="ownly-${order.asset}.${file.format}"`);
    }
    fail(403, 'This purchase does not authorize that action.');
  }
  if (path === '/api/moderation' && method === 'GET') {
    requireRole(user, 'ADMIN', 'MODERATOR');
    return send(res, all('SELECT r.id,r.asset,r.reason,r.resolved,a.title FROM reports r JOIN assets a ON a.id=r.asset ORDER BY r.rowid DESC LIMIT 100'));
  }
  if (path === '/api/moderation' && method === 'POST') {
    requireRole(user, 'ADMIN', 'MODERATOR');
    const data = parse(await body(req));
    const report = get('SELECT * FROM reports WHERE id=? AND resolved=0', data.id);
    if (!report || !['hide','dismiss'].includes(data.action)) fail(400, 'Invalid moderation action.');
    db.exec('BEGIN IMMEDIATE');
    try {
      run('UPDATE reports SET resolved=1 WHERE id=?', report.id);
      if (data.action === 'hide') run('UPDATE assets SET hidden=1 WHERE id=?', report.asset);
      run('INSERT INTO moderation VALUES(?,?,?,?,?)', id(), report.id, user.id, data.action, now());
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return send(res, {});
  }

  const files = { '/': ['index.html','text/html'], '/app.js': ['app.js','text/javascript'], '/style.css': ['style.css','text/css'] };
  if (method === 'GET' && Object.hasOwn(files, path)) {
    const [name, type] = files[path];
    return binary(res, readFileSync(new URL('./' + name, import.meta.url)), type + '; charset=utf-8');
  }
  fail(404, 'Page unavailable.');
}

http.createServer((req,res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  handler(req,res).catch(error => {
    if (!error.status) console.error(error);
    if (!res.headersSent) send(res, { error: error.status ? error.message : 'Something went wrong.' }, error.status || 500);
    else res.end();
  });
}).listen(Number(process.env.PORT || 3000), '0.0.0.0');

