'use strict';

const { URL } = require('url');
const cache = new Map();
const pending = new Map();

function positive(value, fallback, max = 100000) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? Math.min(number, max) : fallback;
}

function publicHttp(value, base) {
    if (typeof value !== 'string' || !value.trim() || value.length > 6000) return '';
    try {
        const url = new URL(value.trim(), base);
        const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
        // The URL parser canonicalizes numeric addresses, including short IPv4 forms.
        const family = host.includes(':') ? 6 : /^\d+\.\d+\.\d+\.\d+$/.test(host) ? 4 : 0;
        if (family === 6 && (!/^[23][a-f\d]{3}:/.test(host) || /^2001:db8:/.test(host))) return '';
        if (!family && (!host.includes('.') || /(^|\.)(localhost|local|lan|internal|home|test|invalid)$/.test(host))) return '';
        if (family === 4) {
            const [a, b] = host.split('.').map(Number);
            if (a === 0 || a === 10 || a === 127 || a >= 224 ||
                (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) ||
                (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) ||
                (a === 198 && (b === 18 || b === 19))) return '';
        }
        return url.href;
    } catch (_) { return ''; }
}

function cached(key,lifetime,loader,keep=()=>true,pendingKey=key) {
    const hit = cache.get(key);
    if(hit && Date.now()<hit.until){cache.delete(key);cache.set(key,hit);return Promise.resolve(hit.value);}
    if (pending.has(pendingKey)) return pending.get(pendingKey);
    const job = Promise.resolve().then(loader).then(value => {
        if(!keep(value))return value;
        cache.delete(key);
        cache.set(key, {until: Date.now() + lifetime, value});
        while (cache.size > 96) cache.delete(cache.keys().next().value);
        return value;
    }).finally(() => pending.delete(pendingKey));
    pending.set(pendingKey, job);
    return job;
}

function cleanText(value, max = 120) {
    const entities = {nbsp:' ', amp:'&', quot:'"', apos:"'", lt:'<', gt:'>'};
    return String(value == null ? '' : value)
        .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')
        .replace(/&(nbsp|amp|quot|apos|lt|gt);/g, (_, k) => entities[k])
        .replace(/[\u0000-\u001F\s]+/g, ' ').trim().slice(0,max);
}

module.exports = {positive, publicHttp, cleanText, cached};
