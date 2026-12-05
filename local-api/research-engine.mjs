// Niko studio design — technical controls for 64×64 synthetic geometry only.
const SIDE = 64;
function pixels(frame) {
    if (!(frame instanceof Uint8ClampedArray) || frame.length !== SIDE * SIDE * 4)
        throw new TypeError('Expected the 64×64 RGBA synthetic fixture.');
    return frame;
}

export function readByExtent(frame) {
    const data = pixels(frame);
    let xmin = SIDE, ymin = SIDE, xmax = -1, ymax = -1, count = 0;
    for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
        const i = 4 * (y * SIDE + x);
        if (Math.min(data[i], data[i + 1], data[i + 2]) < 160) continue;
        count++; xmin = Math.min(xmin, x); ymin = Math.min(ymin, y);
        xmax = Math.max(xmax, x); ymax = Math.max(ymax, y);
    }
    return count < 32 ? null : { xmin, ymin, xmax, ymax };
}

export function readByProjection(frame) {
    const data = pixels(frame), rows = new Uint16Array(SIDE), cols = new Uint16Array(SIDE);
    for (let i = 0; i < SIDE * SIDE; i++) {
        const j = i * 4;
        if ((data[j] * 2 + data[j + 1] * 5 + data[j + 2]) / 8 < 192) continue;
        cols[i % SIDE]++; rows[Math.floor(i / SIDE)]++;
    }
    const span = a => [...a].flatMap((n, i) => n >= 4 ? [i] : []);
    const x = span(cols), y = span(rows);
    return x.length < 4 || y.length < 4 ? null : { xmin: x[0], ymin: y[0], xmax: x.at(-1), ymax: y.at(-1) };
}

function validBox(b) {
    return b && ['xmin','ymin','xmax','ymax'].every(k => Number.isInteger(b[k]) && b[k] >= 0 && b[k] < SIDE)
        && b.xmin < b.xmax && b.ymin < b.ymax;
}

function intersectionOverUnion(a, b) {
    const area = q => (q.xmax - q.xmin + 1) * (q.ymax - q.ymin + 1);
    const overlap = Math.max(0, Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin) + 1) *
        Math.max(0, Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin) + 1);
    return overlap / (area(a) + area(b) - overlap);
}

export function runResearchEngine(frame, readers = [readByExtent, readByProjection]) {
    const data = pixels(frame);
    if (!Array.isArray(readers) || readers.length !== 2 || readers.some(r => typeof r !== 'function'))
        throw new TypeError('Two readers required.');
    const labels = ['luminance_extent', 'luminance_projection'];
    const reads = readers.map((fn, i) => {
        try {
            const b = fn(data.slice());
            return validBox(b) ? { reader: labels[i], status: 'ok', box_px: Object.fromEntries(
                ['xmin','ymin','xmax','ymax'].map(k => [k, b[k]])) } : { reader: labels[i], status: 'no_result' };
        } catch { return { reader: labels[i], status: 'error' }; }
    });
    const overlap = reads.every(r => r.status === 'ok') ? intersectionOverUnion(reads[0].box_px, reads[1].box_px) : null;
    return {
        scope: 'synthetic_geometry_only',
        independent_ai_models: false,
        clinical_use: false,
        decision: overlap !== null && overlap >= 0.9 ? 'synthetic_agreement' : 'abstain',
        reason: overlap === null ? 'reader_unavailable' : overlap < 0.9 ? 'reader_disagreement' : 'geometry_agrees',
        overlap,
        reads
    };
}
