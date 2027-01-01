import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleGatewayWhatsAppAlerts } from '../src/index.js';

test('WhatsApp outage alerts persist without sending offline and retry the same key after recovery', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const env = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'fixture', WHATSAPP_GATEWAY_URL: 'https://gateway.test', WHATSAPP_GATEWAY_TOKEN: 'fixture' };
  const settings = { developer_alert_whatsapp: '919000000001' };
  const state = { active_incident_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
  const rows = []; const sends = []; let fail = true;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === '/rest/v1/whatsapp_sessions') return Response.json([]);
    if (url.pathname === '/rest/v1/gateway_whatsapp_alerts') {
      if (init.method === 'POST') { const body=JSON.parse(init.body); if (!rows.length) rows.push({...body,id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',created_at:'2026-12-31T12:00:00Z',status:'pending'}); return new Response(null,{status:201}); }
      if (init.method === 'PATCH') { Object.assign(rows[0],JSON.parse(init.body)); return new Response(null,{status:204}); }
      return Response.json(rows.filter(row=>row.status==='pending'));
    }
    if (url.hostname === 'gateway.test') { sends.push(JSON.parse(init.body)); if (fail) throw new Error('offline'); return Response.json({success:true,messageId:'provider-1'}); }
    throw new Error(`Unexpected ${url}`);
  };
  await handleGatewayWhatsAppAlerts(env,settings,state,'disconnected');
  await handleGatewayWhatsAppAlerts(env,settings,state,'disconnected');
  assert.equal(rows.length,1); assert.equal(sends.length,0);
  await handleGatewayWhatsAppAlerts(env,settings,{},'connected');
  assert.equal(rows[0].status,'pending');
  fail=false;
  await handleGatewayWhatsAppAlerts(env,settings,{},'connected');
  assert.equal(rows[0].status,'sent');
  assert.ok(sends.every(send=>send.to==='919000000001' && send.idempotencyKey===rows[0].id));
  const count=sends.length;
  await handleGatewayWhatsAppAlerts(env,settings,{},'connected');
  assert.equal(sends.length,count);
});
