'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createRequire} = require('node:module');
const test = require('node:test');
const vm = require('node:vm');

const source = 'danbo_resource_19';
const title = '示例剧';
const request = {source, title, year: '2024', family: '剧集'};
const matching = {vod_id: 19, vod_name: title, vod_year: '2024', type_name: '电视剧',
    vod_play_url: '第1集$https://example.org/episode.m3u8'};

function load(file, includes) {
    const filename = require.resolve('../service/' + file);
    const env = {module: {exports: {}}, ...includes};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), env, {filename});
    return env.module.exports;
}

function catalog(reply) {
    let now = 0;
    const Date = {now: () => now};
    const local = createRequire(require.resolve('../service/catalog.js'));
    const common = load('catalog-common.js', {require: local, Date});
    const requests = [];
    const api = load('catalog.js', {Date, require: name => name === './catalog-net' ? {
        ...common,
        readDocument: async (address, supplied, hops, deadline) => {
            const page = Number(new URL(address).searchParams.get('pg'));
            requests.push({page, deadline});
            const result = await reply(page, deadline);
            return {body: JSON.stringify({code: 1, pagecount: 3, list: result})};
        }
    } : local(name)});
    return {api, requests, advance: ms => {now += ms;}, now: Date.now};
}

test('one deadline allows successful slow matches on the first, second or third page', async () => {
    for (const hitPage of [1, 2, 3]) {
        const fixture = catalog(async page => {
            fixture.advance(9000);
            return page === hitPage ? [matching] : [];
        });
        const result = await fixture.api.editions({...request, requestId: 'operation-1', deadline: 44000});
        assert.equal(result.items[0].playable, true);
        assert.equal(fixture.now(), hitPage * 9000);
        assert.deepEqual(fixture.requests.map(call => call.deadline), [11000, 20000, 29000].slice(0, hitPage));
    }
});

test('an expired lookup is partial and can retry from the first page', async () => {
    const fixture = catalog(async (page, deadline) => {
        const available = deadline - fixture.now();
        fixture.advance(Math.min(9000, available));
        if (available < 9000) throw Error('timeout');
        return page === 3 ? [matching] : [];
    });
    const first = await fixture.api.editions({...request, requestId: 'operation-1', deadline: 22000});
    assert.equal(first.partial, true);
    assert.equal(first.confirmed, false);
    assert.equal(first.items.length, 0);
    assert.equal(fixture.now(), 22000);
    assert.deepEqual(fixture.requests.map(call => call.deadline), [11000, 20000, 22000]);

    const second = await fixture.api.editions({...request, requestId: 'operation-2', deadline: 66000});
    assert.equal(second.items[0].playable, true);
    assert.deepEqual(fixture.requests.map(call => call.page), [1, 2, 3, 1, 2, 3]);
});

test('cancellation stops later pages and allows an identical new lookup before the old page returns', async () => {
    let release, entered;
    const started = new Promise(resolve => {entered = resolve;});
    const pending = new Promise(resolve => {release = resolve;});
    const fixture = catalog(async page => {
        if (page === 2 && fixture.requests.length === 2) {
            entered();
            await pending;
        }
        return page === 3 ? [matching] : [];
    });
    const old = fixture.api.editions({...request, requestId: 'operation-1'});
    await started;
    assert.equal(fixture.api.cancelEditions({requestId: 'operation-1'}).cancelled, true);
    const second = await fixture.api.editions({...request, requestId: 'operation-2'});
    assert.equal(second.confirmed, true);
    release();
    await assert.rejects(old, /取消/);
    assert.equal(fixture.api.cancelEditions({requestId: 'operation-1'}).cancelled, false);
    assert.deepEqual(fixture.requests.map(call => call.page), [1, 2, 1, 2, 3]);
});

test('cancellation immediately after registration prevents even the first request', async () => {
    const fixture = catalog(async () => {assert.fail('a cancelled lookup should not read its first page');});
    const lookup = fixture.api.editions({...request, requestId: 'operation-immediate'});
    assert.equal(fixture.api.cancelEditions({requestId: 'operation-immediate'}).cancelled, true);
    await assert.rejects(lookup, /取消/);
    assert.deepEqual(fixture.requests, []);
});
