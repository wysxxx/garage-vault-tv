'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {JSDOM} = require('jsdom');

const app = path.resolve(__dirname, '../../app');
const flush = () => new Promise(resolve => setImmediate(resolve));
const movie = {id: '71234', title: '示例剧', year: '2024', family: '剧集'};
const candidate = {...movie, id: '7', match: true, playable: true};

async function detail(t) {
    const html = fs.readFileSync(path.join(app, 'index.html'), 'utf8');
    const {window: w} = new JSDOM(html, {url: 'https://widget.example.org/', runScripts: 'outside-only', pretendToBeVisual: true});
    t.after(() => w.close());
    const nativeSet = w.setTimeout.bind(w);
    const nativeClear = w.clearTimeout.bind(w);
    const timers = new Map();
    let now = 0, next = 1000000;
    w.Date.now = () => now;
    w.setTimeout = (run, timeout, ...args) => {
        if (timeout < 26000) return nativeSet(run, timeout, ...args);
        const key = ++next;
        timers.set(key, {run, at: now + timeout});
        return key;
    };
    w.clearTimeout = key => {if (!timers.delete(key)) nativeClear(key);};
    function advance(ms) {
        now += ms;
        for (const [key, timer] of timers) if (timer.at <= now) {
            timers.delete(key);
            timer.run();
        }
    }
    const requests = [], cancellations = [];
    w.IntersectionObserver = class {observe() {} unobserve() {} disconnect() {}};
    w.CSS = {escape: value => String(value).replace(/["\\]/g, '\\$&')};
    w.GarageVaultPlayer = {isOpen: () => false, close() {}};
    w.localStorage.setItem('danbo.favorites', JSON.stringify([{source: 'douban', movie}]));
    w.GarageVaultPlatform = {async catalog(method, p) {
        switch (method) {
        case 'sources': return {sites: [{id: 'xigua', name: '西瓜'}], defaultSource: 'xigua', live: [{id: 'live1'}]};
        case 'discoveryConfig': return {sections: []};
        case 'discover': return {items: []};
        case 'editions': return new Promise(resolve => requests.push({params: p, resolve}));
        case 'cancelEditions': cancellations.push(p.requestId); return {cancelled: true};
        case 'detail': return {...candidate, tracks: [{name: '测试线路', episodes: [{label: '第1集', url: 'https://example.org/ep1.mp4'}]}]};
        case 'streamQuality': return {items: []};
        default: return {};
        }
    }};
    for (const [, name] of html.matchAll(/<script defer src="([^"]+)"/g)) {
        if (name !== 'player.js') w.eval(fs.readFileSync(path.join(app, name), 'utf8'));
    }
    await flush();
    const card = w.document.querySelector('[data-key^="fav-"]');
    assert.ok(card);
    card.click();
    await flush();
    assert.equal(requests.length, 1);
    return {w, requests, cancellations, advance};
}

test('a candidate arriving at 27 seconds still appears in the normal detail view', async t => {
    const {w, requests, cancellations, advance} = await detail(t);
    assert.equal(requests[0].params.deadline, 44000);
    advance(27000);
    await flush();
    assert.deepEqual(cancellations, []);
    requests[0].resolve({items: [candidate]});
    await flush();
    assert.match(w.document.querySelector('[data-key="provider-xigua/7"]').textContent, /西瓜/);
});

test('leaving detail cancels its outstanding edition search', async t => {
    const {w, requests, cancellations} = await detail(t);
    w.document.querySelector('[data-key="detail-back"]').click();
    await flush();
    assert.deepEqual(cancellations, [requests[0].params.requestId]);
    requests[0].resolve({items: [candidate]});
    await flush();
    assert.equal(w.document.querySelector('[data-key="provider-xigua/7"]'), null);
});

test('a timed-out lookup offers retry with a new request ID', async t => {
    const {w, requests, cancellations, advance} = await detail(t);
    advance(45000);
    await flush();
    const retry = w.document.querySelector('[data-key="retry-providers"]');
    assert.ok(retry && !retry.hidden);
    assert.deepEqual(cancellations, [requests[0].params.requestId]);
    retry.click();
    await flush();
    assert.equal(requests.length, 2);
    assert.notEqual(requests[1].params.requestId, requests[0].params.requestId);
    requests[1].resolve({items: [candidate]});
    await flush();
    assert.match(w.document.querySelector('[data-key="provider-xigua/7"]').textContent, /西瓜/);
});
