import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';
import { createLocalApi, demoImage } from './server.mjs';
import { runResearchEngine } from './research-engine.mjs';

const token = 'synthetic-only-token-for-the-test-suite';
const auth = { Authorization: 'Bearer ' + token };
const payload = (image = demoImage(), model = 'niko-medivision-demo') => ({
    model, max_tokens: 80, messages: [{ role: 'user', content: [
        { type: 'text', text: 'Décris brièvement la forme géométrique visible.' },
        { type: 'image_url', image_url: { url: image } }
    ] }]
});

async function host(t, extra = {}) {
    const server = createLocalApi({ token, ...extra });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const root = 'http://127.0.0.1:' + server.address().port;
    return {
        get: (path, opts) => fetch(root + path, opts),
        post: (body, headers = auth) => fetch(root + '/v1/chat/completions', {
            method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
        })
    };
}

test('demo reports its mode and model list; an image API call returns a marked demonstration', async t => {
    const a = await host(t);
    assert.deepEqual(await (await a.get('/health')).json(), {
        mode: 'deterministic-demo', scope: 'synthetic-only', modelChecked: false
    });
    const m = await a.get('/v1/models', { headers: auth });
    assert.equal((await m.json()).data[0].id, 'niko-medivision-demo');
    const r = await a.post(payload());
    assert.equal(r.status, 200);
    const result = await r.json();
    assert.match(result.choices[0].message.content, /Carré.*sans usage clinique/);
    assert.equal(result.niko_research.decision, 'synthetic_agreement');
    assert.equal(result.niko_research.clinical_use, false);
    assert.equal(result.niko_research.independent_ai_models, false);
    assert.deepEqual(result.niko_research.reads[0].box_px, { xmin: 20, ymin: 20, xmax: 43, ymax: 43 });
});

test('rejects unauthenticated callers and other browser origins', async t => {
    const a = await host(t);
    assert.equal((await a.get('/v1/models')).status, 401);
    assert.equal((await a.post(payload(), { ...auth, Origin: 'https://other.invalid' })).status, 403);
    const pre = await a.get('/v1/chat/completions', { method: 'OPTIONS', headers: { Origin: 'http://localhost:8080' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'http://localhost:8080');
    assert.equal((await a.get('/secret', { headers: auth })).status, 404);
});

test('refuses remote URLs, non-demo pixels, other prompts and oversized bodies', async t => {
    const a = await host(t);
    assert.equal((await a.post(payload('https://images.invalid/test.jpg'))).status, 422);
    const wrong = createCanvas(64, 64);
    assert.equal((await a.post(payload(wrong.toDataURL('image/jpeg')))).status, 422);
    assert.equal((await a.post(payload(createCanvas(128, 128).toDataURL('image/jpeg')))).status, 422);
    const edited = payload();
    edited.messages[0].content[0].text = 'Un autre test';
    assert.equal((await a.post(edited)).status, 422);
    assert.equal((await a.post({ example: 'x'.repeat(26 * 1024) })).status, 413);
});

test('loopback mode forwards only a fresh synthetic image to the configured model', async t => {
    let calls = 0;
    const a = await host(t, { localModel: 'research/demo', fetchImpl: async (url, opts) => {
        calls++;
        assert.equal(url, 'http://127.0.0.1:8081/v1/chat/completions');
        assert.equal(opts.redirect, 'error');
        const b = JSON.parse(opts.body);
        assert.equal(b.model, 'research/demo');
        assert.equal(b.messages[0].content[1].image_url.url, demoImage());
        return Response.json({ choices: [{ message: { content: 'Réponse de la doublure locale.' } }] });
    } });
    const r = await a.post(payload(demoImage(), 'research/demo'));
    assert.equal(r.status, 200);
    assert.match((await r.json()).choices[0].message.content, /doublure locale.*sans usage clinique/);
    assert.equal((await a.post(payload('https://images.invalid/survey.jpg', 'research/demo'))).status, 422);
    assert.equal(calls, 1);
});

test('a configured model failure is explicit; it does not silently become a demo success', async t => {
    const a = await host(t, { localModel: 'research/demo', fetchImpl: async () => { throw Error('unreachable'); } });
    assert.equal((await a.post(payload(demoImage(), 'research/demo'))).status, 503);
});


test('research engine abstains on disagreement, missing measurement and reader failure', () => {
    const frame = new Uint8ClampedArray(64 * 64 * 4);
    const a = () => ({ xmin: 1, ymin: 1, xmax: 10, ymax: 10 });
    const other = () => ({ xmin: 20, ymin: 20, xmax: 30, ymax: 30 });
    for (const [reader, reason] of [[other, 'reader_disagreement'], [() => null, 'reader_unavailable'],
        [() => { throw Error('fixture error'); }, 'reader_unavailable']]) {
        const result = runResearchEngine(frame, [a, reader]);
        assert.equal(result.decision, 'abstain');
        assert.equal(result.reason, reason);
        assert.equal(result.clinical_use, false);
    }
    assert.throws(() => runResearchEngine(new Uint8ClampedArray(4)));
});
