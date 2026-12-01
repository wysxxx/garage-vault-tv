'use strict';

const {URL} = require('url');
const {sites, live} = require('./sources.json');
const {positive, publicHttp, readDocument, cleanText, cached} = require('./catalog-net');
const discovery = require('./discovery');
const archive=require('./archive');
const adapters={blender:require('./blender'),loc:require('./loc')};
const quality=require('./quality');
function provider(site) {return site.collection ? archive : adapters[site.provider];}
const {family, namedFamily, areaMatches, yearMatches} = require('./catalog-types');

function findSource(list, id) {
    const entry = list.find(source => source.id === id);
    if (!entry) throw new Error('找不到这个片源。');
    return entry;
}

async function cms(source, params, deadline) {
    const url = new URL(source.url);
    Object.keys(params).forEach(k => {if (params[k] !== '') url.searchParams.set(k, params[k]);});
    const doc = await readDocument(url.href, true, 0, deadline);
    let result;
    try { result = JSON.parse(doc.body); } catch (_) { throw new Error('片源没有返回有效的节目数据。'); }
    if (!result || typeof result!=='object') throw Error('片源没有返回有效的节目数据。');
    if (!Array.isArray(result.list) && result.total!=null && Number(result.total)===0 &&
        ['0','1'].includes(String(result.code))) result.list=[];
    if (Array.isArray(result.list) && !result.list.length && result.total!=null && Number(result.total)===0) return result;
    if (!Array.isArray(result.list) || String(result.code) === '0') throw new Error('片源暂时没有可用的节目数据。');
    result.list=result.list.filter(row=>row && typeof row==='object' && row.vod_id!=null);
    return result;
}

const categoryLifetime=30*60*1000, sourceFamilies=new Map();
let categoryRevision=0;
function knownCategories(source) {
    const snapshot=sourceFamilies.get(source.id);
    return snapshot && Date.now()<snapshot.until ? snapshot : null;
}

function categories(source) {
    return cached('types:' + source.id, categoryLifetime, async () => {
        const d = await cms(source, {ac:'list', pg:'1'});
        const seen = new Set();
        const classes=(Array.isArray(d.class) ? d.class : []).flatMap(c => {
            if(!c || typeof c!=='object')return [];
            const id = String(c.type_id || ''), name = cleanText(c.type_name, 35);
            if (!/^\d+$/.test(id) || !name || seen.has(id)) return [];
            seen.add(id);
            return [{id, name, parent:String(c.type_pid || '')}];
        });
        const index=new Map(classes.map(c=>[c.id,c]));
        const resolved=classes.map(c=>{
            const visited=new Set();
            for (let parent=c; parent && !visited.has(parent.id); parent=index.get(parent.parent)) {
                const group=namedFamily(parent.name);
                if (group) return {...c,family:group};
                visited.add(parent.id);
            }
            return {...c,family:family(c.name)};
        });
        sourceFamilies.set(source.id,{until:Date.now()+categoryLifetime,revision:++categoryRevision,
            families:new Map(resolved.map(c=>[c.id,c.family]))});
        return resolved;
    });
}

function card(source, row) {
    const subject=String(row.vod_douban_id || '');
    const picture=publicHttp(row.vod_pic,source.url);
    return {
        id:String(row.vod_id || ''), title:cleanText(row.vod_name,150),
        picture:emptyPosters.has(picture)?'':picture, remark:cleanText(row.vod_remarks,40),
        year:cleanText(row.vod_year,12).replace(/^(\d{4})\s*[-–—~]$/,'$1'), kind:cleanText(row.type_name || row.vod_class,45),
        area:cleanText(row.vod_area,70), genre:cleanText(row.vod_class,90),
        subject:/^[1-9]\d{2,13}$/.test(subject) ? subject : '',
        family:knownCategories(source)?.families.get(String(row.type_id)) || family(row.type_name || row.vod_class)
    };
}

async function browse(p) {
    const source = findSource(sites, p.source);
    const page = positive(p.page, 1);
    const text = cleanText(p.query || '', 80);
    const adapter=provider(source);
    if(adapter) {
        const data=await adapter.page(source,{query:text,cursor:{page}});
        return {page,pages:data.total!=null ? Math.max(1,Math.ceil(data.total/24)) : page+(data.next?1:0),
            hasMore:!!data.next,items:data.items,classes:[]};
    }
    if(text && source.searchable===false)throw Error('此片源仅开放目录浏览。');
    const category = /^\d{1,10}$/.test(String(p.category || '')) ? String(p.category) : '';
    const key = JSON.stringify(['browse', source.id, category, text, page]);
    const classRequest=categories(source).catch(()=>[]);
    const [items, classes] = await Promise.all([cached(key, 90000, async () => {
        const [d, types]=await Promise.all([cms(source,{ac:'detail',pg:String(page),wd:text,t:category}),classRequest]);
        const families=new Map(types.map(c=>[c.id,c.family]));
        return {page: positive(d.page, page), pages: positive(d.pagecount, page),
            items:d.list.slice(0,80).map(row => {
                const m=card(source,row);
                return {...m,family:families.get(String(row.type_id)) || namedFamily(m.kind) || families.get(category) || m.family};
            }).filter(m => /^\d+$/.test(m.id) && m.title)};
    }), classRequest]);
    return {...items, classes:classes.map(({family,...category})=>category)};
}

// A cursor walks every upstream category and page, including rows filed directly
// under a parent. The UI keeps unused rows when splitting them into TV-sized pages.
async function sourcePage(p) {
    const source=findSource(sites,p.source);
    const adapter=provider(source);
    if (adapter) return adapter.page(source,p);
    if (p.query && source.searchable===false) return {items:[],next:null,total:null,browseOnly:true};
    const filters=p.filters || {}, kind=cleanText(filters.kind,12), query=cleanText(p.query,80);
    let lanes=[''];
    const classes=kind ? await categories(source) : [];
    const families=knownCategories(source)?.families;
    if (kind) {
        const selected=classes.filter(c=>c.family===kind);
        if (selected.length) {
            const genre=cleanText(filters.genre,30);
            function order(c) {
                if (genre && c.name.includes(genre)) return 0;
                return classes.some(child=>child.parent===c.id) ? 2 : 1;
            }
            selected.sort((a,b)=>order(a)-order(b));
            lanes=selected.map(c=>c.id);
        }
    }
    const cursor=p.cursor || {}, page=positive(cursor.page,1);
    const ended=new Set(Array.isArray(cursor.ended) ? cursor.ended.filter(id=>lanes.includes(id)) : []);
    const index=Math.max(0,lanes.indexOf(cursor.lane)), lane=lanes[index];
    const key=JSON.stringify(['sourcePage',source.id,query,lane,page]);
    const batch=await cached(key,120000,async()=>{
        const data=await cms(source,{ac:'detail',pg:String(page),t:lane,wd:query});
        const pages=data.pagecount==null || data.pagecount==='' ? NaN : Number(data.pagecount);
        const total=data.total==null || data.total==='' ? NaN : Number(data.total),needle=normalizedTitle(query);
        const upstreamPage=Number(data.page);
        const paging=Number.isFinite(pages) ? page<pages : data.list.length>0;
        const signature=Number.isFinite(pages) ? '' : data.list.map(r=>String(r.vod_id)).join(',');
        const relevant=!needle ? data.list : data.list.filter(r=>[r.vod_name,r.vod_sub,r.vod_en].some(v=>
            normalizedTitle(v).includes(needle)));
        return {more:paging && page<100000 && !(upstreamPage>0 && upstreamPage<page),signature,
            total:Number.isFinite(total) && total>=0 ? total : null,
            items:relevant.map(row=>({...card(source,row),typeId:String(row.type_id || ''),playable:hasDirect(source,row)}))
                .filter(m=>/^\d+$/.test(m.id) && m.title)};
    });
    const marks=Object.create(null);
    for(const name of lanes)if(typeof cursor.marks?.[name]==='string')marks[name]=cursor.marks[name];
    const repeated=batch.signature && marks[lane]===batch.signature;
    if(!batch.more || repeated)ended.add(lane);
    if(batch.signature && batch.more)marks[lane]=batch.signature;else delete marks[lane];
    let next=null;
    for (let offset=1;offset<=lanes.length;offset++) {
        const n=(index+offset)%lanes.length;
        if (!ended.has(lanes[n])) {next={lane:lanes[n],page:page+(n<=index ? 1 : 0),ended:[...ended]};break;}
    }
    if(next && Object.keys(marks).length)next.marks=marks;
    const items=(repeated?[]:batch.items).map(({typeId,...m})=>({
        ...m,family:families?.get(typeId) || namedFamily(m.kind) || families?.get(lane) || family(m.kind) || m.family
    })).filter(m=>
        (!kind || m.family===kind || !m.family && lane!=='') &&
        (!filters.genre || (m.genre+' '+m.kind).includes(filters.genre)) &&
        areaMatches(filters.area,m.area) && yearMatches(filters.year,m.year));
    return {items,next,total:lane || query ? null : batch.total};
}

function* parts(text,separator,limit) {
    let start=0;
    for(let n=0;n<limit;n++) {
        const end=text.indexOf(separator,start);
        yield end<0 ? text.slice(start) : text.slice(start,end);
        if(end<0)return;
        start=end+separator.length;
    }
}
function* episodes(source,line) {
    for(const raw of parts(line,'#',Infinity)) {
        const split=raw.indexOf('$'),value=(split<0?raw:raw.slice(split+1)).trim();
        if(!/^https?:\/\//i.test(value))continue;
        const url=publicHttp(value,source.url);if(!url)continue;
        const pathname=new URL(url).pathname.toLowerCase();
        const direct=/\.(?:m3u8|mp4|m4v|webm|mov|ts|mkv|mp3|m4a|aac)$/.test(pathname);
        if(!direct && (/\/(?:share|play|embed)\//i.test(pathname) || /\.(html?|aspx?)$/i.test(pathname)))continue;
        yield {label:cleanText(split<0?'':raw.slice(0,split),70) || '正片',url,direct};
    }
}
function hasDirect(source,row) {
    for(const line of parts(String(row.vod_play_url || ''),'$$$',18))
        for(const entry of episodes(source,line))if(entry.direct)return true;
    return false;
}
function tracks(source,row) {
    const names=String(row.vod_play_from || '').split('$$$');
    return Array.from(parts(String(row.vod_play_url || ''),'$$$',18),(line,i)=>({
        name:cleanText(names[i],60) || '线路 '+(i+1),episodes:[...episodes(source,line)]
    })).filter(t=>t.episodes.length).sort((a,b)=>Number(b.episodes.some(e=>e.direct))-Number(a.episodes.some(e=>e.direct)));
}

async function detail(p) {
    const source = findSource(sites, p.source), id=String(p.id || '');
    const adapter=provider(source);
    if (adapter) return adapter.detail(source,p);
    if (!/^\d{1,14}$/.test(id)) throw new Error('节目编号无效。');
    const {typeId,...result}=await cached('detail:'+source.id+':'+id, 120000, async () => {
        const d = await cms(source, {ac:'detail', ids:id});
        const row = d.list.find(v => String(v.vod_id) === id);
        if (!row) throw new Error('这个节目已从片源移除。');
        return {...card(source,row), area:cleanText(row.vod_area,60), director:cleanText(row.vod_director,120),
            actors:cleanText(row.vod_actor,200), synopsis:cleanText(row.vod_content || row.vod_blurb,1600),
            tracks:tracks(source,row),typeId:String(row.type_id || '')};
    });
    return {...result,family:knownCategories(source)?.families.get(typeId) || family(result.kind) || result.family};
}

async function streamQuality(p) {
    const data=await detail({source:p.source,id:p.id});
    const profile=['samsung-q60r','xgimi-z7x','tcl-65a400-pro','android-tv','hisense-55v1kd-r'].includes(p.profile) ? p.profile : '';
    const height=profile==='android-tv' && Number.isInteger(p.displayHeight) && p.displayHeight>0 && p.displayHeight<=32768
        ? p.displayHeight : 0;
    return quality.summarize(data,cleanText(p.episode,70),profile,height);
}


const editionLookups=new Map();
function cancelEditions(p) {
    const lookup=editionLookups.get(p.requestId);
    if (lookup) lookup.cancelled=true;
    return {cancelled:!!lookup};
}

async function editionPage(source,title,page,lookup) {
    const check=()=>{
        if (lookup.cancelled) throw Error('已取消片源匹配。');
        if (Date.now()>=lookup.deadline) throw Error('片源匹配超时，请重试。');
    };
    check();
    const result=await cms(source,{ac:'detail',wd:title,pg:String(page)},Math.min(lookup.deadline,Date.now()+11000));
    check();
    return result;
}

function normalizedTitle(text) {
    return cleanText(text,150).normalize('NFKC').toLowerCase().replace(/[\s·•.。:：、，,！!？?'“”‘’《》()（）\-—]/g,'');
}

async function editions(p) {
    return lookupEditions(p,false,cached);
}

async function lookupEditions(p,artworkOnly,cached) {
    const source=findSource(sites,p.source);
    const adapter=provider(source);
    if (adapter) return adapter.editions(source,p);
    if (source.searchable===false) return {items:[],confirmed:false,browseOnly:true};
    const id=String(p.subject || ''), title=cleanText(p.title,120);
    const year=(String(p.year || '').match(/^(?:18|19|20)\d{2}(?!\d)/) || [''])[0];
    if ((id && !/^[1-9]\d{0,13}$/.test(id)) || !title) throw Error('节目资料不完整。');
    // All requests in this lookup, including redirects, share the same deadline.
    const limit=Date.now()+44000;
    const requestId=typeof p.requestId==='string' && /^[a-z0-9-]{1,60}$/.test(p.requestId) ? p.requestId : '';
    const hasDeadline=Number.isFinite(p.deadline);
    const lookup={cancelled:false,deadline:hasDeadline ? Math.min(limit,p.deadline) : limit};
    if (requestId) {
        if (editionLookups.has(requestId)) throw Error('片源匹配已在进行。');
        editionLookups.set(requestId,lookup);
    }
    return cached(JSON.stringify(['editions',source.id,id,title,year,p.family || '',knownCategories(source)?.revision || 0]),180000,async()=>{
        const result=await editionPage(source,title,1,lookup);
        function matches(rows) {return rows.map(row=>{
            const movie=card(source,row);
            const db=Number(row.vod_douban_id);
            const alias=String(row.vod_sub || '').split(/[,，/|]/).concat(movie.title);
            const same=alias.some(v=>normalizedTitle(v)===normalizedTitle(title));
            const sameFamily=!p.family || !movie.family || p.family===movie.family;
            const cut=t=>(t.match(/解说|预告|花絮|剪辑/) || [''])[0];
            const wantedCut=cut(title+' '+(p.family || '')),actualCut=cut(movie.title+' '+movie.kind);
            const sameCut=wantedCut===actualCut || wantedCut==='解说' && p.family==='解说' && !!actualCut;
            const sameYear=year && movie.year && movie.year.slice(0,4)===year;
            const match=sameCut && sameFamily && (db>0 && id ? String(db)===id && (!year || !movie.year || sameYear) : same && sameYear);
            return {...movie,match,playable:!!match && hasDirect(source,row)};
        }).filter(m=>m.id && m.title);}
        const found=new Map();
        let playable=false,partial=false;
        function collect(rows) {
            for (const item of matches(rows)) {
                if (!item.match) continue;
                const previous=found.get(item.id);
                const preferred=!previous || item.playable && !previous.playable ? item : previous;
                const picture=preferred.picture || previous?.picture || item.picture;
                found.set(item.id,{...preferred,picture});
                playable=playable || item.playable;
            }
        }
        async function loadMore(term,page) {
            try {return await editionPage(source,term,page,lookup);}
            catch(error) {
                if (lookup.cancelled) throw error;
                partial=true;
                return null;
            }
        }
        const foundEnough=()=>artworkOnly ? found.size>0 : playable;
        collect(result.list);
        if (!foundEnough()) {
            const pages=Math.min(3,Number(result.pagecount) || 1);
            for (let page=2;page<=pages && !foundEnough();page++) {
                const next=await loadMore(title,page);
                if (!next) break;
                collect(next.list);
            }
        }
        const head=title.split(/[\s:：·•]+/)[0];
        if (!partial && !foundEnough() && head!==title && head.length>=2) {
            const more=await loadMore(head,1);
            if (more) collect(more.list);
        }
        const exact=[...found.values()];
        return {items:exact,confirmed:!partial && exact.length===1,...(partial?{partial:true}:{})};
    },result=>!result.partial,requestId || hasDeadline ? lookup : undefined).finally(()=>{
        if (requestId) editionLookups.delete(requestId);
    });
}

const posterCache=new Map();
const emptyPosters=new Set([
    "https://www.mdzypic.com/upload/vod/20260823-1/1dddfa30b3443cc5b087fafed5f5cb19.jpg",
    "https://www.mdzypic.com/upload/vod/20260723-1/c906a7b6a7404f29bcbae67146f39d03.jpg",
    "https://www.mdzypic.com/upload/vod/20261027-1/49489e4cce6f2b59c3a18bcd4e2806f4.jpg"
]);
function cachePosterEditions(key,lifetime,load,keep,pendingKey) {
    return cached('poster:'+key,lifetime,load,keep,pendingKey);
}
async function poster(p) {
    const preferred=findSource(sites,p.source), start=positive(p.next,1,5)-1;
    const choices=[...new Set([preferred,...['魔都','量子','如意'].map(n=>sites.find(s=>s.name===n)).filter(Boolean)])];
    const key=JSON.stringify([preferred.id,String(p.subject),String(p.year || ''),cleanText(p.title,120),p.family || '',start]);
    const hit=posterCache.get(key);
    if(hit && Date.now()<hit.until) return hit.data;
    let data={url:'',next:0},partial=false;
    for(let i=start;i<choices.length;i++) {
        let result;
        try {result=await lookupEditions({...p,source:choices[i].id},true,cachePosterEditions);} catch (_) {continue;}
        partial=partial || !!result.partial;
        const edition=result.items.find(m=>m.match && m.picture && !emptyPosters.has(m.picture) &&
            !/(^|\.)(doubanio|douban)\.com$/i.test(new URL(m.picture).hostname));
        if(edition) {data={url:edition.picture,next:i+1<choices.length ? i+2 : 0};break;}
    }
    if (partial && !data.url) return data;
    posterCache.delete(key);posterCache.set(key,{data,until:Date.now()+(data.url?86400000:900000)});
    if(posterCache.size>400)posterCache.delete(posterCache.keys().next().value);
    return data;
}

function channels(body, base) {
    const groups = new Map();
    let group = '频道', next;
    function add(section, name, addresses) {
        const label = cleanText(name,80), key=cleanText(section,70) || '频道';
        if (!label) return;
        const urls=addresses.map(v => v.trim()).filter(v => /^https?:\/\//i.test(v))
            .map(v=>publicHttp(v,base)).filter(Boolean);
        if (!urls.length) return;
        if (!groups.has(key)) groups.set(key,new Map());
        const map=groups.get(key);
        const old=map.get(label) || [];
        map.set(label,[...new Set(old.concat(urls))].slice(0,8));
    }
    for (const raw of body.split(/\r?\n/).slice(0,18000)) {
        const line=raw.trim();
        if (!line) continue;
        if (/^#EXTINF:/i.test(line)) {
            // The first comma outside quoted attributes starts the full channel name.
            let comma=-1,quoted=false;
            for(let i=8;i<line.length;i++) {
                if(line[i]==='"')quoted=!quoted;
                else if(line[i]===',' && !quoted){comma=i;break;}
            }
            if(comma<0){next=null;continue;}
            const match=line.slice(0,comma).match(/(?:^|\s)group-title="([^"]*)"/i);
            next={group:match ? match[1] : group, name:line.slice(comma+1)};
        } else if (!line.startsWith('#')) {
            // In M3U, '$' and '#' belong to the URI; only TXT lists use them as separators.
            if (next) {add(next.group,next.name,[line]);next=null;continue;}
            const comma=line.indexOf(',');
            if (comma<1) continue;
            const name=line.slice(0,comma), value=line.slice(comma+1).trim();
            if (/^#genre#$/i.test(value)) group=name;
            else add(group,name,value.split('#').map(v=>v.split('$')[0]));
        }
    }
    return groups;
}

async function livePage(p) {
    const source=findSource(live,p.source);
    const lists=await cached('live:'+source.id, 10*60*1000,async ()=>{
        const d=await readDocument(source.url);
        const parsed=channels(d.body,d.url);
        if (!parsed.size) throw new Error('这份直播表暂时没有可用的网络频道。');
        return parsed;
    });
    const groups=[...lists.keys()];
    const initial=groups.find(name => /央视频道|专享央视/.test(name)) || groups.find(name => !name.includes('更新时间')) || groups[0];
    const group=lists.has(p.group) ? p.group : initial;
    const all=[...lists.get(group).entries()];
    const pages=Math.max(1,Math.ceil(all.length/48)),page=Math.min(positive(p.page,1),pages);
    return {groups,group,page,pages,items:all.slice((page-1)*48,page*48).map(([name,urls])=>({name,urls}))};
}

function sources() {
    const names = entries => entries.map(({id,name,searchable})=>({id,name,searchable:searchable!==false}));
    const preferred=sites.find(s=>s.name==='魔都') || sites[0];
    return {sites:names(sites),live:names(live),defaultSource:preferred.id};
}

module.exports={sources,browse,sourcePage,detail,editions,cancelEditions,streamQuality,poster,livePage,...discovery};
