'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createRequire} = require('node:module');
const test = require('node:test');
const vm = require('node:vm');

const wanted = {source: 'danbo_resource_19', title: '示例剧', year: '2024', family: '剧集'};
const poster = 'https://example.org/poster.jpg';
const metadata = {vod_id: 1, vod_name: wanted.title, vod_year: wanted.year, type_name: '电视剧', vod_pic: poster};

function service(file, overrides = {}) {
    const filename = require.resolve('../service/' + file);
    const local = createRequire(filename);
    const context = {module: {exports: {}}, require: name => Object.prototype.hasOwnProperty.call(overrides,name) ?
        overrides[name] : local(name)};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, {filename});
    return context.module.exports;
}

function catalog(reply) {
    return service('catalog.js', {'./catalog-net': {
        ...service('catalog-common.js'),
        readDocument: async address => {
            const url = new URL(address);
            const page = Number(url.searchParams.get('pg'));
            return {body: JSON.stringify({code: 1, ...await reply(page, url)})};
        }
    }});
}

test('a partial paged search keeps metadata without preventing a complete retry', async () => {
    let failing = true;
    const api = catalog(page => {
        if (page === 2 && failing) throw Error('timeout');
        return {pagecount: 2, list: page === 1 ? [metadata] :
            [{...metadata, vod_play_url: '第1集$https://example.org/ep1.mp4'}]};
    });
    const partial = await api.editions({...wanted, requestId: 'attempt-1'});
    assert.equal(partial.partial, true);
    assert.deepEqual(Array.from(partial.items, item => [item.playable, item.picture]), [[false, poster]]);

    failing = false;
    const complete = await api.editions({...wanted, requestId: 'attempt-2'});
    assert.equal(complete.confirmed, true);
    assert.deepEqual(Array.from(complete.items, item => [item.playable, item.picture]), [[true, poster]]);
});

test('a partial artwork search does not cache a missing poster, while a metadata match can cache the poster', async () => {
    let ready = false;
    const primary = new URL(require('../service/sources.json').sites.find(site => site.id === wanted.source).url).hostname;
    const visits = [];
    const api = catalog((page, url) => {
        if (url.hostname !== primary) return {pagecount: 1, list: []};
        visits.push(page);
        if (!ready && page === 2) throw Error('timeout');
        return {pagecount: 2, list: ready ? [metadata] : []};
    });
    assert.equal((await api.poster(wanted)).url, '');
    assert.deepEqual(visits, [1, 2]);
    ready = true;
    assert.equal((await api.poster(wanted)).url, poster);
    assert.equal((await api.poster(wanted)).url, poster);
    assert.deepEqual(visits, [1, 2, 1]);
});
