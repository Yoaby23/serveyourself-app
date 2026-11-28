import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../supabase/functions/mercado-pago-disconnect/index.ts', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '');

function setup(restaurant, user = { id: 'merchant' }, access = restaurant && { staff_role: 'owner', restaurant_id: restaurant.id }) {
    const changes = [];
    let handler;
    const query = {
        update(values) { changes.push(['update', ...Object.entries(values)]); return this; },
        eq(column, value) { changes.push(['filter', column, value]); return this; },
        select() { return this; },
        maybeSingle: async () => ({ data: restaurant })
    };

    vm.runInNewContext(stripTypeScriptTypes(source), {
        Deno: { env: { get: name => name }, serve: fn => { handler = fn; } },
        createClient: (_url, key) => key === 'SUPABASE_ANON_KEY'
            ? { auth: { getUser: async () => ({ data: { user } }) },
                rpc: name => { assert.equal(name, 'get_my_restaurant_access'); return { maybeSingle: async () => ({ data: access }) }; } }
            : { from: table => { assert.equal(table, 'profiles'); return query; } },
        jsonResponse: (_request, body, status = 200) => Response.json(body, { status })
    });

    return {
        changes,
        pause: () => handler(new Request('https://edge.test', { method: 'POST', headers: { authorization: 'Bearer test' } }))
    };
}

test('pausing online checkout preserves the connected merchant and does not delete payment credentials', async () => {
    const { changes, pause } = setup({ id: 'merchant' });
    const response = await pause();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { paused: true });
    assert.deepEqual(changes, [
        ['update', ['payment_online', false]],
        ['filter', 'id', 'merchant'],
        ['filter', 'role', 'negocio']
    ]);
});

test('pausing checkout requires an authenticated restaurant', async () => {
    assert.equal((await setup(null).pause()).status, 403);
    const noSession = setup(null, null);
    assert.equal((await noSession.pause()).status, 401);
    assert.deepEqual(noSession.changes, []);
});

test('manager pauses only the assigned restaurant and ordinary staff are denied', async () => {
    const actor = { id: 'employee' };
    const manager = setup({ id: 'merchant' }, actor, { staff_role: 'manager', restaurant_id: 'merchant' });
    assert.equal((await manager.pause()).status, 200);
    assert.ok(manager.changes.some(change => change.join(':') === 'filter:id:merchant'));
    const waiter = setup({ id: 'merchant' }, actor, { staff_role: 'waiter', restaurant_id: 'merchant' });
    assert.equal((await waiter.pause()).status, 403);
    assert.deepEqual(waiter.changes, []);
});
