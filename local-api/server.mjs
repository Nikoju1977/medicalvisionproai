import http from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { runResearchEngine } from './research-engine.mjs';

const DEMO_MODEL = 'niko-medivision-demo';
const API_ORIGIN = 'http://localhost:8080';
const LOCAL_MODEL_URL = 'http://127.0.0.1:8081/v1/chat/completions';
const PROMPT = 'Décris brièvement la forme géométrique visible.';
const sha = value => createHash('sha256').update(value).digest();
const JPEG_LIMIT = 12 * 1024;
const BODY_LIMIT = 24 * 1024;

function sampleCanvas() {
    const canvas = createCanvas(64, 64);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#222'; ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#eee'; ctx.fillRect(20, 20, 24, 24);
    return canvas;
}
export function demoImage() { return sampleCanvas().toDataURL('image/jpeg', 0.9); }

function jpegSize(bytes) {
    if (bytes[0] !== 255 || bytes[1] !== 216) return null;
    // Inspect dimensions before decoding; this API accepts only the 64×64 demo.
    for (let i = 2; i + 8 < bytes.length;) {
        if (bytes[i++] !== 255) return null;
        while (bytes[i] === 255) i++;
        const op = bytes[i++];
        if (op === 218 || op === 217 || i + 7 >= bytes.length) return null;
        const len = bytes.readUInt16BE(i);
        if (len < 2 || i + len > bytes.length) return null;
        if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(op))
            return len >= 8 ? [bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3)] : null;
        i += len;
    }
    return null;
}

async function isDemo(body, model) {
    if (body?.model !== model || body.stream === true || !Array.isArray(body.messages) ||
        body.messages.length !== 1 || body.messages[0]?.role !== 'user') return false;
    const c = body.messages[0].content;
    if (!Array.isArray(c) || c.length !== 2 || c[0]?.type !== 'text' || c[0].text !== PROMPT || c[1]?.type !== 'image_url') return false;
    const url = typeof c[1].image_url === 'string' ? c[1].image_url : c[1].image_url?.url;
    const match = typeof url === 'string' && /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
    if (!match) return false;
    const bytes = Buffer.from(match[1], 'base64');
    if (bytes.length > JPEG_LIMIT || jpegSize(bytes)?.join('x') !== '64x64') return false;
    try {
        const image = await loadImage(bytes);
        if (image.width !== 64 || image.height !== 64) return false;
        const canvas = createCanvas(64, 64), ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const actual = ctx.getImageData(0, 0, 64, 64).data;
        const expected = sampleCanvas().getContext('2d').getImageData(0, 0, 64, 64).data;
        let different = 0;
        for (let i = 0; i < actual.length; i += 4) {
            if (Math.max(...[0, 1, 2].map(j => Math.abs(actual[i + j] - expected[i + j]))) > 26) different++;
        }
        // JPEG artifacts are allowed; arbitrary photos and DICOM are not.
        return different <= 32 ? actual : null;
    } catch { return false; }
}

async function boundedJSON(stream, maxBytes) {
    let count = 0;
    const chunks = [];
    for await (const chunk of stream) {
        const part = Buffer.from(chunk);
        count += part.length;
        if (count > maxBytes) throw new RangeError('body_limit');
        chunks.push(part);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createLocalApi({ token, localModel, modelToken, fetchImpl = globalThis.fetch } = {}) {
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token ?? '')) throw new TypeError('Définir MEDI_API_TOKEN : 32 caractères alphanumériques, - ou _ au minimum.');
    if (localModel && !/^[\w.\/-]{1,120}$/.test(localModel)) throw new TypeError('Identifiant de modèle invalide.');
    const model = localModel || DEMO_MODEL, expected = sha('Bearer ' + token);
    let active = false;
    return http.createServer({ requestTimeout: 20000, headersTimeout: 10000, maxHeaderSize: 8192 }, async (req, res) => {
        const json = (code, body) => {
            res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(body));
        };
        const error = (code, message) => json(code, { error: { message } });
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Vary', 'Origin');
        if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(req.headers.host || ''))
            return error(403, 'Accès local uniquement.');
        if (req.headers.origin && req.headers.origin !== API_ORIGIN && req.headers.origin !== 'http://127.0.0.1:8080')
            return error(403, 'Origine non autorisée.');
        if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        const route = req.url;
        if (route === '/health' && req.method === 'GET') return json(200, {
            mode: localModel ? 'loopback-model-configured' : 'deterministic-demo', scope: 'synthetic-only', modelChecked: false
        });
        if (!['/v1/models', '/v1/chat/completions'].includes(route)) return error(404, 'Route inconnue.');
        if (req.method === 'OPTIONS') {
            res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            res.writeHead(204); return res.end();
        }
        if (!timingSafeEqual(expected, sha(String(req.headers.authorization || '')))) return error(401, 'Jeton local requis.');
        if (route === '/v1/models' && req.method === 'GET') return json(200, { object: 'list',
            data: [{ id: model, object: 'model', owned_by: 'Niko studio design', capabilities: { vision: true } }]
        });
        if (route !== '/v1/chat/completions' || req.method !== 'POST') return error(405, 'Méthode refusée.');
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return error(415, 'JSON requis.');
        if (Number(req.headers['content-length'] || 0) > BODY_LIMIT) return error(413, 'Requête trop grande.');
        if (active) return error(429, 'Un test local est déjà en cours.');
        active = true;
        try {
            // HTTP incoming streams are read up to the cap, including chunked input.
            let body;
            try { body = await boundedJSON(req.iterator({ destroyOnReturn: false }), BODY_LIMIT); }
            catch (e) { req.resume(); return error(e instanceof RangeError ? 413 : 400, 'Requête invalide ou trop grande.'); }
            const frame = await isDemo(body, model);
            if (!frame) return error(422, 'Uniquement le test géométrique intégré à MediVision ; aucune image patient.');
            const research = runResearchEngine(frame);
            if (research.decision === 'abstain') return error(422, 'Les deux lectures de la mire ne concordent pas.');
            let description = 'Carré gris clair centré sur un fond gris foncé.';
            if (localModel) {
                try {
                    const reply = await fetchImpl(LOCAL_MODEL_URL, {
                        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(35000),
                        headers: { 'Content-Type': 'application/json', ...(modelToken ? { Authorization: 'Bearer ' + modelToken } : {}) },
                        body: JSON.stringify({ model, max_tokens: 80, temperature: 0, messages: [{ role: 'user', content: [
                            { type: 'text', text: PROMPT },
                            { type: 'image_url', image_url: { url: demoImage() } }
                        ] }] })
                    });
                    if (!reply.ok) { await reply.body?.cancel(); return error(502, 'Le moteur local a refusé la requête.'); }
                    const result = await boundedJSON(reply.body, 24 * 1024);
                    const candidate = result?.choices?.[0]?.message?.content;
                    if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > 800)
                        return error(502, 'Réponse du moteur local invalide.');
                    description = candidate.trim();
                } catch { return error(503, 'Le moteur local n’est pas joignable ou a dépassé le délai.'); }
            }
            return json(200, { id: 'chatcmpl-' + randomUUID(), object: 'chat.completion', model, niko_research: research,
                choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant',
                    content: description + ' [Démonstration synthétique, sans usage clinique.]'
                } }]
            });
        } catch { return error(500, 'Le test local n’a pas abouti.'); }
        finally { active = false; }
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const port = Number(process.env.MEDI_API_PORT || 8791);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new TypeError('Port local invalide.');
        const server = createLocalApi({ token: process.env.MEDI_API_TOKEN, localModel: process.env.MEDI_LOCAL_MODEL, modelToken: process.env.MEDI_LOCAL_MODEL_TOKEN });
        server.on('error', () => { console.error('Impossible de démarrer le serveur local (port indisponible).'); process.exitCode = 1; });
        server.listen(port, '127.0.0.1', () => console.log('Niko API Medical — démonstration locale : http://127.0.0.1:' + port + '/v1 — images de démonstration uniquement.'));
    } catch (e) { console.error(e.message); process.exitCode = 1; }
}
