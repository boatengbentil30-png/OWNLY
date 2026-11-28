import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import sharp from 'sharp';

test('photo sale lifecycle with an isolated provider stub', async t => {
  const data = await mkdtemp(join(tmpdir(),'ownly-smoke-'));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const origin = 'http://localhost:' + port;
  const secret = 'sk_test_local_stub';
  const preload = join(data,'provider.mjs');
  await writeFile(preload,`
const initialized = new Map();
globalThis.fetch = async (url, options) => {
  const endpoint = new URL(url);
  if (endpoint.origin !== 'https://api.paystack.co') throw Error('Unexpected outbound request');
  if (endpoint.pathname === '/transaction/initialize') {
    const data = JSON.parse(options.body);
    initialized.set(data.reference, data);
    return Response.json({ status:true, data:{ reference:data.reference, authorization_url:'https://checkout.paystack.com/stub' } });
  }
  const reference = endpoint.pathname.split('/').pop();
  const order = initialized.get(reference);
  return Response.json({ status:true, data:{ id:100, domain:'test', status:'success', reference, amount:Number(order.amount), currency:order.currency } });
};
`);
  const child = spawn(process.execPath,['--import',pathToFileURL(preload).href,'server.mjs'],{
    env:{...process.env,DATA_DIR:data,PORT:String(port),PUBLIC_ORIGIN:origin,PAYSTACK_SECRET_KEY:secret,ADMIN_USER_ID:''},
    stdio:['ignore','ignore','pipe']
  });
  let logs = '';
  child.stderr.on('data', chunk => logs += chunk);
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await new Promise(resolve => child.once('exit',resolve));
    }
    await rm(data,{recursive:true,force:true});
  });
  const request = (path,{cookie,json,raw,headers={}}={}) => fetch(origin + path,{
    method:json !== undefined || raw !== undefined ? 'POST' : 'GET',
    headers:{origin,...(cookie && {cookie}),...(json !== undefined && {'Content-Type':'application/json'}),...headers},
    body:raw ?? (json === undefined ? undefined : JSON.stringify(json))
  });
  for(let i=0;i<60;i++) {
    if (child.exitCode !== null) assert.fail(logs);
    try { if ((await request('/api/session')).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve,100));
  }
  async function account(name, kind = 'personal') {
    const response = await request('/api/register',{json:{name,kind,role:'ADMIN',roles:['ADMIN','MODERATOR','FINANCE_ADMIN'],email:name+'@example.test',password:'Long fictional passphrase'}});
    assert.equal(response.status,200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const creator = await account('creator');
  const buyer = await account('buyer', 'business');
  const other = await account('other');
  assert.equal((await (await request('/api/session',{cookie:buyer})).json()).user.kind,'business');
  const photo = await sharp({create:{width:1200,height:800,channels:3,background:'#317750'}}).png().toBuffer();
  const upload = '/api/assets?title=Green+photo&rights=yes&personal=1000&commercial=2000';
  assert.equal((await request(upload,{raw:photo})).status,401);
  assert.equal((await request(upload,{cookie:creator,raw:Buffer.from('invalid')})).status,400);
  const published = await request(upload,{cookie:creator,raw:photo});
  assert.equal(published.status,201,await published.clone().text());
  const {id} = await published.json();
  assert.equal((await request(upload,{cookie:creator,raw:photo})).status,409);
  const asset = '/api/assets/' + id;
  const creatorIdentity = (await (await request('/api/session',{cookie:creator})).json()).user.id;
  const buyerSession = await (await request('/api/session',{cookie:buyer})).json();
  assert.deepEqual(buyerSession.roles,['CREATOR','BUYER','BUSINESS']);
  assert.equal((await request('/api/admin/overview',{cookie:buyer})).status,403);
  assert.equal((await request('/api/finance/commissions',{cookie:buyer})).status,403);
  const profileEdit = await request('/api/profile',{cookie:creator,json:{name:'Creator profile',bio:'Original photography',role:'ADMIN'}});
  assert.equal(profileEdit.status,200);
  const profile = await (await request('/api/creators/'+creatorIdentity)).json();
  assert.equal(profile.bio,'Original photography');
  assert.equal(profile.email,undefined);
  assert.deepEqual((await (await request('/api/session',{cookie:creator})).json()).roles,['CREATOR','BUYER']);
  const feed = async () => (await (await request('/api/feed',{cookie:buyer})).json()).map(post=>post.id);
  assert.deepEqual(await feed(),[]);
  const follow = following => request('/api/creators/'+creatorIdentity+'/follow',{cookie:buyer,json:{following}});
  assert.equal((await follow(true)).status,200);
  assert.equal((await follow(true)).status,200);
  assert.deepEqual(await feed(),[id]);
  assert.equal((await follow(false)).status,200);
  assert.deepEqual(await feed(),[]);

  const changeVisibility = (cookie,visibility) => request(asset+'/visibility',{cookie,json:{visibility}});
  assert.equal((await changeVisibility(buyer,'private')).status,403);
  assert.equal((await changeVisibility(creator,'draft')).status,200);
  assert.equal((await request(asset+'/preview',{cookie:creator})).status,200);
  assert.equal((await request(asset+'/preview',{cookie:buyer})).status,404);
  assert.equal((await changeVisibility(creator,'private')).status,200);
  assert.equal((await request(asset)).status,404);
  assert.equal((await changeVisibility(creator,'unlisted')).status,200);
  assert.equal((await request(asset)).status,200);
  assert.deepEqual(await (await request('/api/assets')).json(),[]);
  const react = (kind,active) => request(asset+'/reaction',{cookie:buyer,json:{kind,active}});
  assert.equal((await react('like',true)).status,200);
  assert.equal((await react('like',true)).status,200);
  assert.equal((await (await request(asset)).json()).likes,1);
  assert.equal((await react('save',true)).status,200);
  assert.deepEqual((await (await request('/api/saved',{cookie:buyer})).json()).map(row=>row.id),[id]);
  assert.deepEqual(await (await request('/api/saved',{cookie:other})).json(),[]);
  assert.equal((await changeVisibility(creator,'private')).status,200);
  assert.deepEqual(await (await request('/api/saved',{cookie:buyer})).json(),[]);
  assert.equal((await changeVisibility(creator,'public')).status,200);
  assert.equal((await request('/api/admin/health',{cookie:buyer})).status,403);
  assert.equal((await request('/api/admin/audit',{cookie:buyer})).status,403);
  const passport = await (await request(asset)).json();
  assert.equal(passport.hash,createHash('sha256').update(photo).digest('hex'));
  assert.equal(passport.claim,'Claim registered');
  const check = cookie => request('/api/reuse-check',{cookie,json:{fingerprint:passport.hash}});
  assert.equal((await check()).status,401);
  assert.deepEqual(await (await check(creator)).json(),[]);
  assert.deepEqual((await (await check(buyer)).json()).map(match => match.id),[id]);
  const preview = Buffer.from(await (await request(asset+'/preview')).arrayBuffer());
  assert.equal((await sharp(preview).metadata()).width,960);
  assert.notDeepEqual(preview,photo);
  assert.equal((await request(asset+'/original')).status,404);
  assert.equal((await request(asset+'/checkout',{cookie:buyer,json:{kind:'personal',amount:1}})).status,200);
  const purchases = await (await request('/api/library',{cookie:buyer})).json();
  const order = purchases.purchases[0].id;
  assert.equal(purchases.purchases[0].amount,1000);
  const orderPath = '/api/orders/'+order;
  assert.equal((await request(orderPath+'/download',{cookie:buyer})).status,403);
  assert.equal((await request(orderPath+'/verify',{cookie:other,json:{}})).status,404);
  const event = JSON.stringify({event:'charge.success',data:{reference:order}});
  assert.equal((await request('/api/webhooks/paystack',{raw:event})).status,401);
  const signature = createHmac('sha512',secret).update(event).digest('hex');
  const webhook = () => request('/api/webhooks/paystack',{raw:event,headers:{'x-paystack-signature':signature}});
  const confirmations = await Promise.all([webhook(),webhook(),request(orderPath+'/verify',{cookie:buyer,json:{}})]);
  for (const confirmation of confirmations) assert.equal(confirmation.status,200,await confirmation.clone().text());
  assert.equal((await request(orderPath+'/download',{cookie:other})).status,404);
  assert.deepEqual(Buffer.from(await (await request(orderPath+'/download',{cookie:buyer})).arrayBuffer()),photo);
  assert.match(await (await request(orderPath+'/licence',{cookie:buyer})).text(),/Personal|personal/);
  const earnings = (await (await request('/api/library',{cookie:creator})).json()).earnings;
  assert.deepEqual(earnings.map(row=>row.amount),[850]);
  assert.equal((await request(asset+'/report',{cookie:buyer,json:{reason:'Review requested'}})).status,201);
  assert.equal((await request('/api/moderation',{cookie:buyer})).status,403);
});


