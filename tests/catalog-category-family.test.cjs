'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createRequire} = require('node:module');
const test = require('node:test');
const vm = require('node:vm');

const filename = require.resolve('../service/catalog.js');
const local = createRequire(filename);
const source = 'danbo_resource_19';

function catalog(classes, rows) {
    const commonFile = require.resolve('../service/catalog-common.js');
    const common = {module: {exports: {}}, require: local};
    vm.runInNewContext(fs.readFileSync(commonFile, 'utf8'), common, {filename: commonFile});
    const calls = [];
    const env = {module: {exports: {}}, require: name => name === './catalog-net' ? {
        ...common.module.exports,
        readDocument: async address => {
            const query = new URL(address).searchParams;
            calls.push(query);
            const table = Object.values(rows).flat();
            const matches = item => query.has('ids') ? String(item.vod_id) === query.get('ids') : item.vod_name === query.get('wd');
            const result = query.get('ac') === 'list' ? {class: classes, list: []} :
                {pagecount: 1, list: query.has('ids') || query.has('wd') ? table.filter(matches) : rows[query.get('t') || ''] || []};
            return {body: JSON.stringify({code: 1, ...result})};
        }
    } : local(name)};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), env, {filename});
    return {...env.module.exports, calls};
}

const type = (type_id, type_name, type_pid) => ({type_id, type_name, type_pid});
const row = (vod_id, type_id, type_name, vod_class = '爱情') =>
    ({vod_id, type_id, type_name, vod_class, vod_name: '节目' + vod_id});

async function pages(api, filters) {
    let cursor = null;
    const results = [];
    do {
        const batch = await api.sourcePage({source, filters, cursor});
        results.push(...batch.items);
        cursor = batch.next;
    } while (cursor);
    return results.map(({id, family}) => [id, family]).sort();
}

test('genre children inherit the catalog family, while explicitly named families keep their own lane', async () => {
    const classes = [
        type(1, '电视剧'), type(2, '爱情', 1), type(3, '电影'), type(4, '爱情', 3),
        type(5, '纪录片', 3), type(6, '校园爱情', 2)
    ];
    const api = catalog(classes, {
        1: [row(11, 1, '电视剧')],
        2: [{...row(12, 2, '爱情'), vod_year: '2024', vod_play_url: '第1集$https://example.org/ep1.mp4'}, row(15, 4, '爱情')],
        3: [row(13, 3, '电影')],
        4: [row(14, 4, '爱情')],
        5: [row(16, 5, '纪录片', '自然')],
        6: [row(17, undefined, '校园爱情')]
    });
    const lookup = {source, title: '节目12', year: '2024', family: '剧集'};
    assert.equal((await api.editions(lookup)).items.length, 0);
    assert.equal((await api.detail({source, id: '12'})).family, '电影');
    assert.deepEqual(await pages(api, {kind: '剧集', genre: '爱情'}),
        [['11', '剧集'], ['12', '剧集'], ['17', '剧集']]);
    assert.deepEqual(await pages(api, {kind: '电影', genre: '爱情'}), [['13', '电影'], ['14', '电影']]);
    assert.deepEqual(await pages(api, {kind: '纪录片'}), [['16', '纪录片']]);
    const legacyBrowse = await api.browse({source, category: '2'});
    assert.equal(legacyBrowse.items[0].family, '剧集');
    assert.equal(legacyBrowse.items[1].family, '电影');
    assert.equal((await api.sourcePage({source, query: lookup.title})).items[0].family, '剧集');
    assert.equal((await api.detail({source, id: '12'})).family, '剧集');
    assert.equal((await api.editions(lookup)).items[0].playable, true);
    assert.equal((await api.editions({...lookup, family: '电影'})).items.length, 0);
    assert.equal(api.calls.filter(query => query.get('ac') === 'list').length, 1);
    assert.equal(api.calls.filter(query => query.has('ids')).length, 1);
});

test('a missing category tree preserves name-based fallback', async () => {
    const api = catalog([], {'': [row(1, 2, '爱情片'), row(2, 3, '电视剧')]});
    assert.deepEqual(await pages(api, {kind: '电影'}), [['1', '电影']]);
    assert.deepEqual(await pages(api, {kind: '剧集'}), [['2', '剧集']]);
});
