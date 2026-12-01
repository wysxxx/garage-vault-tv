'use strict';

const families = [
    ['纪录片', /纪录|记录片|纪实/],
    ['短剧', /短剧|微短|爽文/],
    ['综艺', /综艺|真人秀|脱口秀|晚会/],
    ['动漫', /动漫|动画|卡通|番剧/],
    ['体育', /体育|赛事|足球|篮球|网球|联赛|世界杯/],
    ['剧集', /连续剧|剧集|电视剧|剧场|港剧|美剧|剧$/],
    ['电影', /电影|片$|动作|喜剧|爱情|科幻|恐怖|悬疑|剧情|战争|犯罪|惊悚/]
];

function family(name) {
    const text=String(name || '').trim();
    if(/^(喜剧|悲剧|歌剧)$/.test(text)) return '';
    if (/解说|预告|花絮|剪辑/.test(text)) return '解说';
    if (/动漫电影|动画电影|动画片/.test(text)) return '动漫';
    for (const [value, pattern] of families) if (pattern.test(text)) return value;
    return '';
}

// Genre names such as 爱情 or 动作片 do not set a category's family when its parent does.
function namedFamily(name) {
    const value=family(name);
    return value==='电影' && !/电影|影片/.test(name) ? '' : value;
}

function areaMatches(label, area) {
    if (!label) return true;
    const value=String(area || '').replace(/中國/g,'中国').replace(/臺灣|台灣|臺湾/g,'台湾').replace(/澳門/g,'澳门')
        .replace(/大陸/g,'大陆').replace(/內地/g,'内地').replace(/國/g,'国').replace(/韓/g,'韩').replace(/\s+/g,'');
    if(label==='中国大陆')return /大陆|内地|中国/.test(value.replace(/中国(?:香港|台湾|澳门)/g,''));
    const aliases={'中国香港':'香港','中国台湾':'台湾','韩国':'韩国','美国':'美国','日本':'日本',
        '英国':'英国','法国':'法国','泰国':'泰国','印度':'印度','荷兰':'荷兰'};
    return label==='韩国' ? /韩国|南韩/.test(value) : Object.hasOwnProperty.call(aliases,label) && value.includes(aliases[label]);
}

function yearMatches(label, year) {
    if (!label) return true;
    const match=/^\d{4}/.exec(year);
    if (!match) return false;
    const y=Number(match[0]);
    if (label==='更早') return y<1980;
    return label.endsWith('年代') ? Math.floor(y/10)*10===Number(label.slice(0,4)) : String(y)===label;
}

module.exports={family,namedFamily,areaMatches,yearMatches};
