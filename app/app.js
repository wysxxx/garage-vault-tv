'use strict';
(() => {
  const {el,button,action,icon,clock:stamp}=window.GarageVaultUI;
  const $ = id => document.getElementById(id);
  const main=$('main'), picker=$('picker'), sheet=$('filter-sheet');
  const player=window.GarageVaultPlayer, Library=window.GarageVaultLibrary, Posters=window.GarageVaultPosterLoader;
  const discoverySource='douban', episodesPerPage=48;
  const adaptivePlayback=!!window.GarageVaultPlatform?.adaptivePlayback;
  const autoQualityLabel=adaptivePlayback ? '自适应优先' : '画质优先';

  // Each destination in the top bar. Film, series and variety pages share the same three views.
  const groups={
    movie:[{id:'hot_gaia',name:'热门',section:'hot_gaia'},
      {id:'rank_list_movie',name:'榜单',section:'rank_list_movie'},
      {id:'movie',name:'全部电影',section:'movie'}],
    series:[{id:'tv_hot',name:'热播',section:'tv_hot'},
      {id:'rank_series',name:'榜单',section:'rank_list_tv',only:{'榜单':['tv_real_time_hotest','tv_chinese_best_weekly','tv_global_best_weekly']}},
      {id:'tv_series',name:'全部剧集',section:'tv',fixed:{'类型':'电视剧','综艺形式':''}}],
    shows:[{id:'show_hot',name:'热播',section:'show_hot'},
      {id:'rank_shows',name:'榜单',section:'rank_list_tv',only:{'榜单':['show_chinese_best_weekly','show_global_best_weekly']}},
      {id:'tv_shows',name:'全部综艺',section:'tv',fixed:{'类型':'综艺','电视剧形式':''}}]
  };
  const libraryView={id:'library',name:'片库',local:true};
  const shelves=[
    {key:'hot_gaia',title:'热门电影',tab:'movie',view:'hot_gaia',section:'hot_gaia',values:{}},
    {key:'tv_hot',title:'热播剧集',tab:'series',view:'tv_hot',section:'tv_hot',values:{}},
    {key:'movie_weekly_best',title:'一周口碑电影榜',tab:'movie',view:'rank_list_movie',section:'rank_list_movie',values:{'榜单':'movie_weekly_best'},ranked:true},
    {key:'show_hot',title:'热播综艺',tab:'shows',view:'show_hot',section:'show_hot',values:{}},
    {key:'tv_chinese_best_weekly',title:'华语口碑剧集榜',tab:'series',view:'rank_series',section:'rank_list_tv',values:{'榜单':'tv_chinese_best_weekly'},ranked:true},
    {key:'tv_american',title:'热播欧美剧',tab:'series',view:'tv_hot',section:'tv_hot',values:{type:'tv_american'}},
    {key:'tv_animation',title:'热播动画',tab:'series',view:'tv_hot',section:'tv_hot',values:{type:'tv_animation'}}
  ];

  let sections=[], registry, site, liveSite;
  let tab='home', detailView=null, version=0, heroIndex=0, heroFeature=null, previewHero=null, booted=false;
  const chosen={movie:'hot_gaia',series:'tv_hot',shows:'show_hot',mine:'history'};
  const savedFilters=readSaved('filters',{});
  const preferences=savedFilters && typeof savedFilters==='object' && !Array.isArray(savedFilters) ? savedFilters : {};
  const library={page:1}, search={draft:'',query:'',page:1}, live={group:''};
  const catalogs={}, sourceTotals=new Map(), feeds=new Map(), shelfCache=new Map();
  let unwatch=null, nearEnd=null, cleanups=[];
  let returnFocus='', catalogScroll=0, pickerAnchor=null, facetAnchor=null, facetDraft=null;
  let pointer=false, pointerX=-1, pointerY=-1, toastTimer=0;

  // ---------- Saved state ----------
  function readSaved(key, otherwise) {
    try { const value=localStorage.getItem('danbo.'+key); return value ? JSON.parse(value) : otherwise; }
    catch (_) { return otherwise; }
  }
  function store(key, value) { try { localStorage.setItem('danbo.'+key, JSON.stringify(value)); } catch (_) {} }
  function validSaved(r) {return !!(r && typeof r.source==='string' && r.movie?.id && typeof r.movie.title==='string');}
  function activeSource(id) {return registry.sites.some(s=>s.id===id);}
  function sameSaved(source,movie,r) {return Library.sameWork(source,movie,r.source,r.movie);}
  function historyItems() {
    const records=readSaved('history',[]);
    return Array.isArray(records) ? records.filter(validSaved).slice(0,60) : [];
  }
  function savedFavorites() {
    const value=readSaved('favorites',[]);
    return Array.isArray(value) ? value.filter(validSaved).slice(0,200) : [];
  }
  function unfinished(r) {return !r.ended && r.position>5 && (!r.duration || r.position+10<r.duration);}
  function record(source, movie, episode, track, position, duration, ended, edition) {
    const rest=historyItems().filter(r=>{
      if(r.source===source && String(r.movie.id)===String(movie.id))return false;
      return activeSource(r.source) || !!r.edition || !!edition || !sameSaved(source,movie,r);
    });
    const {id,title,picture,still,year,kind,remark,area,subject,family}=movie;
    rest.unshift({source,movie:{id,title,picture,still,year,kind,remark,area,subject,family},episode,track,position,duration,ended,...(edition?{edition}:{})});
    store('history',rest.slice(0,60));
  }
  function favoriteButton(source,movie) {
    const current=()=>savedFavorites().some(r=>sameSaved(source,movie,r));
    const b=button('',()=>{
      let list=savedFavorites();
      if(list.some(r=>sameSaved(source,movie,r)))list=list.filter(r=>!sameSaved(source,movie,r));
      else {
        const {id,title,picture,still,year,remark,kind,rating,area,subject,family}=movie;
        list.unshift({source,movie:{id,title,picture,still,year,remark,kind,rating,area,subject,family}});
      }
      store('favorites',list.slice(0,200));refresh();
      toast(current()?'已加入收藏':'已取消收藏');
    },'favorite');
    function refresh() {
      const active=current();
      b.replaceChildren(icon(active?'check':'plus'),el('span','label',active?'已收藏':'收藏'));
      b.setAttribute('aria-pressed',String(active));
    }
    refresh();return b;
  }

  // ---------- The television's catalogue service ----------
  let nextEditionRequest=0;
  function api(method, params={}, cancels) {
    const edition=method==='editions';
    const timeout=edition ? 45000 : method==='discover' &&
      (params.values?.['地区']==='国外' || params.values?.['类型']==='综艺') ? 55000 : 26000;
    if(edition)params={...params,deadline:Date.now()+44000,
      requestId:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+(++nextEditionRequest)};
    return new Promise((resolve, reject) => {
      let bridge=null,complete=false;
      function done(error,data) {
        if(complete)return;
        complete=true;clearTimeout(timer);if(cancels)cancels.delete(cancel);
        if(error)reject(error); else resolve(data);
      }
      function cancel(message) {
        if(complete)return;
        done(new Error(message || '已取消片源匹配。'));
        if(bridge)try { bridge.cancel(); } catch (_) {}
        if(edition)api('cancelEditions',{requestId:params.requestId}).catch(()=>{});
      }
      const timer=setTimeout(()=>cancel('片源响应超时，可重试或切换片源。'),timeout);
      if(cancels)cancels.add(cancel);
      if(window.GarageVaultPlatform?.catalog) {
        Promise.resolve().then(()=>{if(!complete)return window.GarageVaultPlatform.catalog(method,params);}).then(data=>done(null,data),done);
        return;
      }
      if(typeof WebOSServiceBridge!=='function') { done(new Error('电视数据服务未就绪。')); return; }
      bridge=new WebOSServiceBridge();
      bridge.onservicecallback=raw=>{
        try {
          const reply=JSON.parse(raw);
          done(reply.returnValue ? null : new Error(reply.errorText || '电视数据服务暂时不可用。'), reply.data);
        } catch (e) { done(e); }
      };
      try { bridge.call('luna://com.local.danbotv.catalog/'+method, JSON.stringify(params)); }
      catch (error) { done(error); }
    });
  }

  // ---------- Focus ----------
  // Scrolling is animated here rather than by the browser, so that a second key press made
  // while the page is still gliding is measured against where things will come to rest.
  const motion=new Map();
  function glide(scroller,x,y,quick) {
    x=Math.max(0,Math.min(x,scroller.scrollWidth-scroller.clientWidth));
    y=Math.max(0,Math.min(y,scroller.scrollHeight-scroller.clientHeight));
    const running=motion.get(scroller);
    if(running)cancelAnimationFrame(running.frame);
    const fromX=scroller.scrollLeft, fromY=scroller.scrollTop;
    if(quick || Math.abs(x-fromX)<1 && Math.abs(y-fromY)<1) {
      motion.delete(scroller);scroller.scrollLeft=x;scroller.scrollTop=y;return;
    }
    const state={x,y,frame:0}, began=performance.now();
    motion.set(scroller,state);
    (function step(now) {
      const t=Math.min(1,Math.max(0,(now-began)/165)), eased=1-Math.pow(1-t,3);
      if(x!==fromX)scroller.scrollLeft=fromX+(x-fromX)*eased;
      if(y!==fromY)scroller.scrollTop=fromY+(y-fromY)*eased;
      if(t<1)state.frame=requestAnimationFrame(step); else motion.delete(scroller);
    })(began);
  }
  function restingAt(scroller) {
    const state=motion.get(scroller);
    return state ? {x:state.x,y:state.y} : {x:scroller.scrollLeft,y:scroller.scrollTop};
  }
  function settledRect(node) {
    const r=node.getBoundingClientRect();
    let dx=0, dy=0;
    for(const [scroller,state] of motion)if(scroller!==node && scroller.contains(node)) {
      dx+=state.x-scroller.scrollLeft;dy+=state.y-scroller.scrollTop;
    }
    return {left:r.left-dx,right:r.right-dx,top:r.top-dy,bottom:r.bottom-dy,width:r.width,height:r.height};
  }
  // Bring the focused control into view: a shelf slides sideways, the page keeps the whole row on screen.
  function reveal(node,quick) {
    const lane=node.closest('.h-scroll');
    if(lane) {
      const a=lane.getBoundingClientRect(), b=settledRect(node);
      const pad=parseFloat(getComputedStyle(lane).paddingLeft) || 0;
      const dx=b.left<a.left+pad ? b.left-(a.left+pad) : b.right>a.right-pad ? b.right-(a.right-pad) : 0;
      if(Math.abs(dx)>1)glide(lane,restingAt(lane).x+dx,lane.scrollTop,quick);
    }
    if(main.contains(node)) {
      const block=node.closest('[data-reveal]');
      if(block && block.dataset.reveal==='top') {glide(main,0,0,quick);return;}
      const frame=main.getBoundingClientRect();
      let r=settledRect(block || node);
      if(r.height>frame.height*.86)r=settledRect(node);
      const top=frame.top+frame.height*.04, bottom=frame.bottom-frame.height*.08;
      const dy=r.top<top ? r.top-top : r.bottom>bottom ? r.bottom-bottom : 0;
      if(Math.abs(dy)>1)glide(main,0,restingAt(main).y+dy,quick);
    } else if(node.closest('.sheet,#player-panel'))node.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function focus(node,quick) {
    if(!node)return;
    try { node.focus({preventScroll:true}); } catch (_) { node.focus(); }
    reveal(node,quick);
  }
  function canRestore(previous) {
    if(!picker.hidden || !sheet.hidden || player.isOpen())return false;
    const active=document.activeElement;
    return !active || active===document.body || active===main || active===previous || !active.isConnected;
  }
  function focusKey(key) { return key ? main.querySelector('[data-key="'+CSS.escape(key)+'"]') : null; }
  function activeTab() { return document.querySelector('#topbar [data-tab="'+tab+'"]'); }
  function scope() { return player.isOpen() ? player.scope() : !sheet.hidden ? sheet : !picker.hidden ? picker : $('shell'); }
  let lastDirection='',lastMove=0;
  function navigate(direction,quick) {
    const now=performance.now();
    quick=quick || direction===lastDirection && now-lastMove<180;
    lastDirection=direction;lastMove=now;
    const root=scope(), current=document.activeElement;
    const horizontal=direction==='left' || direction==='right';
    const sign=direction==='left' || direction==='up' ? -1 : 1;
    const sibling=sign>0 ? 'nextElementSibling' : 'previousElementSibling';
    const parent=current?.parentElement;
    if(root.contains(current) && parent?.matches('.row,.grid') && current.matches('button.card')) {
      if(horizontal) {
        const next=current[sibling];
        if(next?.matches('button.card:not(:disabled)') && (parent.matches('.row') || next.offsetTop===current.offsetTop))focus(next,quick);
        return;
      }
      if(parent.matches('.row')) {
        let section=parent.parentElement[sibling];
        while(section?.matches('.shelf')) {
          const row=section.querySelector('.row'), first=row.firstElementChild;
          if(!first?.matches('button.card')) {section=section[sibling];continue;}
          const second=first.nextElementSibling;
          if(!second) {focus(first,quick);return;}
          const a=settledRect(current), b=settledRect(first), step=settledRect(second).left-b.left;
          const index=Math.round(((a.left+a.right)-(b.left+b.right))/(2*step));
          focus(row.children[Math.min(row.childElementCount-1,Math.max(0,index))],quick);return;
        }
      } else {
        const columns=getComputedStyle(parent).gridTemplateColumns.trim().split(/\s+/).length;
        const index=Array.prototype.indexOf.call(parent.children,current)+sign*columns;
        if(index>=0 && index<parent.childElementCount) {focus(parent.children[index],quick);return;}
      }
    }
    const shell=root===$('shell'), inPage=shell && main.contains(current);
    const entering=shell && !inPage && direction==='down';
    if(shell && !inPage && direction==='up')return;
    const lane=horizontal && current?.closest('.h-scroll');
    const menu=shell && !inPage && horizontal ? $('topbar') : root;
    const items=[...(lane || menu).querySelectorAll('button:not(:disabled),input:not(:disabled)')].filter(n=>n.getClientRects().length);
    if(!items.includes(current)) {
      focus(root.querySelector('[aria-pressed="true"]') || (root===$('shell') && activeTab()) || items[0],quick);return;
    }
    const a=settledRect(current);
    const ax=(a.left+a.right)/2, ay=(a.top+a.bottom)/2;
    function pick(list) {
      if(horizontal) {
        let best=null, score=Infinity;
        for(const n of list) {
          if(n===current)continue;
          const b=settledRect(n), forward=((b.left+b.right)/2-ax)*sign;
          if(forward<2 || Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)<1)continue;
          const cost=forward+Math.abs((b.top+b.bottom)/2-ay)*1.8;
          if(cost<score) {best=n;score=cost;}
        }
        return best;
      }
      // Up and down go to the nearest row first, then to the closest control within that row.
      const rows=[];
      for(const n of list) {
        if(n===current)continue;
        const b=settledRect(n);
        if(sign<0 ? b.bottom>a.top+3 : b.top<a.bottom-3)continue;
        rows.push({n,b,gap:sign<0 ? a.top-b.bottom : b.top-a.bottom});
      }
      if(!rows.length)return null;
      const nearest=rows.reduce((x,y)=>y.gap<x.gap ? y : x).b;
      const row=rows.filter(({b})=>!(sign<0 ? b.bottom<=nearest.top+3 : b.top>=nearest.bottom-3));
      // Coming down from the top bar lands on the row's selected control, or on its first one.
      if(entering) {
        const chosen=row.filter(({n})=>n.getAttribute('aria-pressed')==='true');
        return (chosen.length ? chosen : row).reduce((x,y)=>y.b.left<x.b.left ? y : x).n;
      }
      let best=null, score=Infinity;
      for(const {n,b} of row) {
        const apart=Math.max(0,b.left-a.right,a.left-b.right);
        const cost=apart*4+Math.abs((b.left+b.right)/2-ax);
        if(cost<score) {best=n;score=cost;}
      }
      return best;
    }
    // Left and right stay inside a shelf instead of jumping to whatever sits beside it.
    // Content that has scrolled up behind the top bar still counts as below it.
    let pool=items;
    if(shell && !lane) {
      pool=items.filter(n=>main.contains(n)===(inPage || direction==='down'));
    }
    let best=pick(pool);
    if(lane && !best)return;
    if(!best && inPage && direction==='up')best=activeTab();
    if(best && !horizontal) {
      // Arriving at a set of tabs or choices lands on the one that is selected.
      const zone=best.closest('[data-enter]');
      if(zone && !zone.contains(current)) {
        const selected=zone.querySelector('[aria-current],[aria-pressed="true"]');
        if(selected && items.includes(selected))best=selected;
      }
    }
    focus(best,quick);
  }

  // ---------- Small building blocks ----------
  function toast(text) {
    const node=$('toast');
    node.textContent=text;node.hidden=false;
    clearTimeout(toastTimer);toastTimer=setTimeout(()=>{node.hidden=true;},2200);
  }
  function label(list, id) { const hit=list.find(entry=>entry.id===id); return hit ? hit.name : ''; }
  function notice(message, retry, busy) {
    const box=el('div','notice');box.setAttribute('role','status');
    if(busy) {const ring=el('i','spinner');ring.style.display='inline-block';box.append(ring);}
    box.append(el('p','',message));
    if(retry)box.append(button('重试',retry,'retry'));
    return box;
  }
  function clearMain() {
    for(const dispose of cleanups.splice(0))dispose();
    for(const state of motion.values())cancelAnimationFrame(state.frame);
    motion.clear();
    nearEnd=null;
    backdrop.clear();heroFeature=previewHero=null;
    Posters.release(main);
    main.replaceChildren();main.scrollTop=0;
  }

  const backdrop=window.GarageVaultBackdrop($('backdrop'),subject=>api('backdrop',{subject}));
  const features=new WeakMap(), tone=document.querySelector('#ambient canvas');
  main.addEventListener('scroll',()=>{
    if(nearEnd && main.scrollTop+main.clientHeight>main.scrollHeight-main.clientHeight*.9)nearEnd();
  },{passive:true});
  $('shell').addEventListener('focusin',e=>{
    if(detailView)return;
    const tile=e.target.closest('.card'), feature=tile && features.get(tile.firstElementChild);
    if(tab==='home') {
      if(previewHero)previewHero(feature,tile);
      backdrop.select(feature || (!tile && heroFeature));return;
    }
    const img=feature?.img;
    if(img?.complete && img.naturalWidth)tone.getContext('2d')?.drawImage(img,0,0,4,3);
  });

  function artwork(movie,source) {
    const art=el('span','art'), placeholder=el('span','fallback',movie.title), img=el('img','poster');
    art.setAttribute('aria-hidden','true');img.alt='';img.decoding='async';art.append(placeholder,img);
    const discovery=source===discoverySource, retired=!discovery && !activeSource(source);
    if(retired)movie={...movie,picture:'',pictures:[],still:''};
    const feature={movie,source,img};features.set(art,feature);
    img.onload=()=>backdrop.poster(feature);
    Posters.attach(art,img,movie,discovery || retired ? site : source,discovery,api);
    return art;
  }
  function card(movie,source,options={}) {
    const key=(options.prefix || 'movie')+'-'+source+'-'+movie.id;
    const tile=button('',()=>openDetail(source,movie,key,!!options.autoplay),key,'card');
    const art=artwork(movie,source), rank=options.ranked ? movie.rank || options.rank : 0;
    if(rank)art.append(el('span','scrim'),el('span','rank',String(rank)));
    if(options.progress>0) {
      const bar=el('span','progress'), fill=el('i');
      fill.style.width=Math.round(Math.min(1,options.progress)*100)+'%';bar.append(fill);
      art.append(el('span','scrim'),bar);
    }
    const copy=el('span','card-copy'), small=el('small');
    let spoken=options.sub || '';
    if(options.sub!==undefined)small.textContent=options.sub;
    else {
      const rest=[movie.year,movie.kind,movie.remark].filter(Boolean).join(' · ');
      if(movie.rating)small.append(el('b','','★ '+movie.rating));
      small.append((movie.rating && rest ? ' · ' : '')+rest);
      spoken=[rank?'第 '+rank+' 名':'',movie.rating?movie.rating+' 分':'',rest].filter(Boolean).join('，');
    }
    copy.append(el('strong','',movie.title),small);
    tile.append(art,copy);
    tile.title=movie.title;tile.setAttribute('aria-label',movie.title+(spoken?'，'+spoken:''));
    return tile;
  }
  function metaLine(node,movie,extra=[],badges=[]) {
    node.replaceChildren();
    if(movie.rating) {const score=el('span','score');score.append(icon('star'),movie.rating);node.append(score);}
    for(const part of extra.filter(Boolean))node.append(el('span','',part));
    for(const badge of badges)node.append(el('i','badge',badge));
  }
  function qualityBadges(text) {
    const out=[];
    for(const part of String(text || '').split(' · ')) {
      let m;
      if((m=/^(\d+)p$/.exec(part))) {const h=Number(m[1]);out.push(h>=2160?'4K':h>=1440?'2K':h+'P');}
      else if((m=/^(\d+)×(\d+)$/.exec(part))) {const w=Number(m[1]);out.push(w>=3800?'4K':w>=2500?'2K':w>=1900?'1080P':w>=1260?'720P':part);}
      else if(['杜比视界','HDR','HLG','杜比全景声'].includes(part))out.push(part);
      else if((m=/^(\d+) 声道$/.exec(part))) {const c=Number(m[1]);if(c>=6)out.push(c>=8?'7.1':'5.1');}
      else if((m=/^([\d.]+) fps$/.exec(part)) && Number(m[1])>=48)out.push(Math.round(Number(m[1]))+' FPS');
    }
    return out;
  }

  // ---------- Sheets ----------
  function showPicker(title, options, current, anchor, select) {
    $('picker-title').textContent=title;
    const choices=$('choices');choices.replaceChildren();choices.className='';
    pickerAnchor=anchor;
    for(const option of options) {
      const item=button(option.name,()=>{closePicker();select(option.id);});
      item.setAttribute('aria-pressed',String(option.id===current));
      choices.append(item);
    }
    picker.hidden=false;
    focus(choices.querySelector('[aria-pressed="true"]') || choices.querySelector('button'));
  }
  function closePicker() {
    picker.hidden=true;
    if(pickerAnchor && pickerAnchor.isConnected)focus(pickerAnchor);
  }
  function showSources(anchor) {
    pickerAnchor=anchor;$('picker-title').textContent='已接入的片源';
    const choices=$('choices');choices.replaceChildren();choices.className='';
    const origins=catalogs.library?.session.origins || [];
    for(const origin of registry.sites) {
      const state=origins.find(o=>o.site.id===origin.id), count=sourceTotals.get(origin.id);
      const info=[state?.error ? '暂未响应' : Number.isFinite(count) ? count.toLocaleString()+' 部' : '',origin.searchable===false ? '仅支持浏览' : ''].filter(Boolean).join(' · ');
      const row=el('p');row.append(el('b','',origin.name),info || '已接入');choices.append(row);
    }
    const close=button('好',closePicker,'close-origins','closer');choices.append(close);
    picker.hidden=false;focus(close);
  }
  function showReading(view) {
    pickerAnchor=view.synopsisToggle;$('picker-title').textContent=view.movie.title;
    const choices=$('choices');choices.replaceChildren();choices.className='reading-mode';
    const m=view.data || {};
    const text=[m.director?'导演　'+m.director:'',m.actors?'主演　'+m.actors:'',m.synopsis || ''].filter(Boolean).join('\n\n');
    const close=button('好',closePicker,'close-reading','closer');
    choices.append(el('div','reading',text),close);
    picker.hidden=false;focus(close);
  }
  function confirmSheet(title,okLabel,anchor,run) {
    showPicker(title,[{id:'no',name:'取消'},{id:'yes',name:okLabel}],'no',anchor,choice=>{if(choice==='yes')run();});
  }

  // ---------- Filters ----------
  function fieldsOf(view) {
    if(view.local)return Library.section.fields;
    const section=sections.find(s=>s.id===view.section);
    if(!section)return [];
    return section.fields.filter(f=>!(view.fixed && Object.prototype.hasOwnProperty.call(view.fixed,f.key))).map(f=>{
      const allowed=view.only && view.only[f.key];
      return allowed ? {...f,value:f.value.filter(v=>allowed.includes(v.v))} : f;
    }).filter(f=>f.value.length);
  }
  function valuesOf(view) {
    // The older combined TV and ranking pages stored their choices under the section ID.
    const saved=preferences[view.id] || preferences[view.section] || {}, result={...(view.fixed || {})};
    for(const f of fieldsOf(view))result[f.key]=(f.value.find(v=>v.v===saved[f.key]) || f.value[0]).v;
    return result;
  }
  function choose(view,changes) {
    const next={...valuesOf(view),...changes};
    for(const key of Object.keys(view.fixed || {}))delete next[key];
    preferences[view.id]=next;store('filters',preferences);
  }
  function resetPages() {library.page=1;}
  // Short lists of choices sit on the page; long ones open in a side sheet.
  function facetBar(view,redraw) {
    const fields=fieldsOf(view), values=valuesOf(view);
    const inline=fields.filter(f=>f.value.length<=8), rest=fields.filter(f=>f.value.length>8);
    if(!inline.length && !rest.length)return null;
    const bar=el('div','facets h-scroll');bar.dataset.reveal='top';
    for(const field of inline) {
      const group=el('div','group');group.setAttribute('data-enter','');group.setAttribute('role','group');group.setAttribute('aria-label',field.name);
      if(inline.length>1 || rest.length)group.append(el('span','',field.name));
      for(const choice of field.value) {
        const key='facet-'+field.key+'-'+choice.v;
        const b=button(choice.n,()=>{choose(view,{[field.key]:choice.v});resetPages();redraw(key);},key,'chip');
        b.setAttribute('aria-pressed',String(values[field.key]===choice.v));group.append(b);
      }
      bar.append(group);
    }
    if(rest.length) {
      const active=rest.filter(f=>values[f.key]!==f.value[0].v).map(f=>f.value.find(v=>v.v===values[f.key]).n);
      const open=action('filter',active.length ? active.join(' · ') : '筛选',()=>openFacets(view,rest,open,redraw),'open-filter','open-filter'+(active.length?' primary':''));
      bar.append(open);
    }
    return bar;
  }
  function closeFacets() {
    sheet.hidden=true;facetDraft=null;
    if(facetAnchor && facetAnchor.isConnected)focus(facetAnchor);
  }
  function renderFacets(field,value) {
    const rows=$('facet-rows');rows.replaceChildren();
    for(const f of facetDraft.fields) {
      const row=el('section','facet-row');row.append(el('h3','',f.name));
      const group=el('div','facet-options');group.setAttribute('role','group');group.setAttribute('aria-label',f.name);group.setAttribute('data-enter','');
      for(const choice of f.value) {
        const b=button(choice.n,()=>{facetDraft.values[f.key]=choice.v;renderFacets(f.key,choice.v);},null,'chip');
        b.dataset.field=f.key;b.dataset.value=choice.v;b.setAttribute('aria-pressed',String(facetDraft.values[f.key]===choice.v));
        group.append(b);
      }
      row.append(group);rows.append(row);
    }
    const options=[...rows.querySelectorAll('button')];
    focus(options.find(b=>b.dataset.field===field && b.dataset.value===value) || rows.querySelector('[aria-pressed="true"]'),true);
  }
  function openFacets(view,fields,anchor,redraw) {
    const values=valuesOf(view);
    facetAnchor=anchor;
    facetDraft={view,fields,redraw,values:Object.fromEntries(fields.map(f=>[f.key,values[f.key]]))};
    $('filter-heading').textContent='筛选'+view.name.replace(/^全部/,'');
    sheet.hidden=false;renderFacets();
  }
  $('apply-filters').onclick=()=>{
    const {view,values,redraw}=facetDraft;
    choose(view,values);resetPages();closeFacets();redraw('open-filter');
  };
  $('cancel-filters').onclick=closeFacets;
  $('reset-filters').onclick=()=>{
    for(const f of facetDraft.fields)facetDraft.values[f.key]=f.value[0].v;
    renderFacets();
  };

  // ---------- Top bar ----------
  function tick() {
    const date=new Date();
    $('clock').textContent=String(date.getHours()).padStart(2,'0')+':'+String(date.getMinutes()).padStart(2,'0');
  }
  tick();setInterval(tick,20000);
  function updateHeader() {
    document.body.classList.toggle('with-detail',!!detailView);
    document.querySelectorAll('#topbar [data-tab]').forEach(b=>{
      if(b.dataset.tab===tab)b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current');
    });
    document.body.classList.toggle('vivid',!!detailView || tab==='home');
  }
  function switchTab(value,key) {
    if(!registry)return;
    tab=value;detailView=null;catalogScroll=0;draw(key?{key}:{});
  }
  document.querySelectorAll('#topbar button[data-tab]').forEach(b=>b.onclick=()=>switchTab(b.dataset.tab));

  // ---------- A growing wall of posters ----------
  // More rows are read as the viewer nears the end, so there are no page buttons to aim at.
  function drawFeed(spec,options,token) {
    let feed=feeds.get(spec.key);
    if(!feed) {
      feed={items:[],page:0,more:true,asOf:'',partial:false};
      feeds.set(spec.key,feed);
      if(feeds.size>8)feeds.delete(feeds.keys().next().value);
    }
    const grid=el('div',spec.gridClass || 'grid'), tail=el('div','tail');
    main.append(grid,tail);
    const prior=document.activeElement;
    let shown=0, busy=false, failed='', dry=0, restored=false, returnToTail=false;
    function paint() {
      const before=document.activeElement;
      for(;shown<feed.items.length;shown++)grid.append(spec.render(feed.items[shown],shown,feed));
      if(spec.onPaint)spec.onPaint(feed);
      tail.replaceChildren();
      if(busy)tail.append(el('i','spinner'));
      else if(failed || feed.partial)tail.append(el('span','',failed || '部分节目资料未能核对'),button('重试',()=>more(true),'retry'));
      else if(feed.more && dry>=4)tail.append(button('继续检索',()=>more(true),'continue'));
      else if(!feed.items.length && !feed.more)tail.append(el('span','',spec.empty || '没有找到节目。'));
      else if(!feed.more && feed.items.length>18)tail.append(el('span','','已经到底了'));
      if(!busy && returnToTail) {
        returnToTail=false;
        if(document.activeElement===document.body)focus(tail.querySelector('button') || grid.lastElementChild || activeTab(),true);
      } else if(!returnToTail && before && before!==document.body && !before.isConnected && canRestore(before))focus(focusKey(before.dataset.key) || grid.lastElementChild,true);
      if(!restored && (feed.items.length || !busy && (feed.page>0 || failed || !feed.more))) {
        restored=true;
        const goal=focusKey(options.key) || (options.key==='first' ? grid.querySelector('button') : null);
        if(goal && canRestore(prior)) {if(options.scroll)main.scrollTop=options.scroll;focus(goal,true);}
      }
    }
    async function more(force) {
      if(busy || token!==version || !force && (!feed.more || feed.partial || failed || dry>=4))return;
      const page=feed.partial ? feed.page : feed.page+1;
      if(force) {dry=0;returnToTail=tail.contains(document.activeElement);}
      busy=true;failed='';paint();
      try {
        const data=await spec.load(page);
        if(token!==version)return;
        feed.page=Number(data.page) || page;
        feed.more=Number.isInteger(data.pages) ? feed.page<data.pages : !!data.hasMore;
        feed.asOf=data.asOf || feed.asOf;feed.partial=!!data.partial;
        if(spec.onData)spec.onData(data,feed);
        const seen=new Set(feed.items.map(spec.id)), previousCount=feed.items.length;
        for(const item of data.items) {
          const id=spec.id(item);
          if(!seen.has(id)) {seen.add(id);feed.items.push(item);}
        }
        dry=feed.items.length>previousCount ? 0 : dry+1;
      } catch (error) {
        if(token!==version)return;
        failed=error.message || '暂时无法读取。';
      }
      busy=false;paint();
      // Keep reading until the first screen is full, without chasing an empty filter forever.
      if(!failed && !feed.partial && feed.more && (dry ? dry<4 : main.scrollHeight<=main.clientHeight*1.5))more();
    }
    nearEnd=()=>more();
    paint();
    if(!feed.items.length || feed.more && main.scrollHeight<=main.clientHeight*1.5)more();
  }

  // ---------- Home ----------
  function shelfBlock(title,note) {
    const block=el('section','shelf');block.dataset.reveal='';
    const heading=el('h2','',title);
    if(note)heading.append(el('small','',note));
    const row=el('div','row h-scroll');
    block.append(heading,row);
    return {block,row,heading};
  }
  function mountHero(hero,items) {
    const copy=el('div','hero-copy'), art=el('div','hero-art');
    const title=el('h1'), meta=el('p','meta'), dots=el('div','dots'), eyebrow=el('p','eyebrow');
    let previewTimer=0;
    const watch=action('play','立即观看',()=>openDetail(heroFeature.source,heroFeature.movie,'hero-play',true),'hero-play','primary');
    const info=action('info','详情',()=>openDetail(heroFeature.source,heroFeature.movie,'hero-info'),'hero-info');
    const actions=el('div','actions');actions.append(watch,info);
    items.forEach(()=>dots.append(el('i')));
    copy.append(eyebrow,title,meta,actions,dots);
    hero.replaceChildren(copy,art);
    function fill(m=items[heroIndex%items.length],source=discoverySource,caption='今日热门') {
      const index=source===discoverySource ? items.findIndex(item=>item.id===m.id) : -1;
      if(index>=0)heroIndex=index;
      eyebrow.textContent=caption;dots.hidden=index<0;
      title.textContent=m.title;metaLine(meta,m,[m.year,m.area,m.kind]);
      [...dots.children].forEach((dot,i)=>dot.classList.toggle('on',i===index));
      Posters.release(art);
      const frame=artwork(m,source);
      art.replaceChildren(frame);heroFeature=features.get(frame);
      if(!document.activeElement.closest('.shelf'))backdrop.select(heroFeature);
    }
    fill();
    previewHero=(feature,tile)=>{
      clearTimeout(previewTimer);
      if(!feature || feature.movie.id===heroFeature.movie.id && feature.source===heroFeature.source)return;
      previewTimer=setTimeout(()=>{
        if(document.activeElement!==tile || main.scrollTop>=hero.offsetHeight)return;
        const heading=tile.closest('.shelf')?.querySelector('h2');
        fill(feature.movie,feature.source,heading?.firstChild?.textContent || '首页');
      },180);
    };
    cleanups.push(()=>clearTimeout(previewTimer));
    if(items.length<2)return;
    const timer=setInterval(()=>{
      if(document.hidden || player.isOpen() || detailView || tab!=='home' || main.scrollTop>40 || main.contains(document.activeElement) || !picker.hidden)return;
      hero.classList.add('swap');
      setTimeout(()=>{heroIndex=(heroIndex+1)%items.length;if(hero.isConnected)fill();hero.classList.remove('swap');},360);
    },11000);
    cleanups.push(()=>clearInterval(timer));
  }
  function drawHome(options,token) {
    const hero=el('section','hero');hero.dataset.reveal='top';main.append(hero);
    const prior=document.activeElement;
    let restored=false, heroReady=false;
    function settle() {
      if(restored)return;
      const goal=focusKey(options.key);
      if(goal) {
        restored=true;
        if(canRestore(prior)) {if(options.scroll)main.scrollTop=options.scroll;focus(goal,true);}
      }
    }
    const resume=historyItems().filter(unfinished).slice(0,12);
    if(resume.length) {
      const {block,row}=shelfBlock('继续观看');
      for(const r of resume) {
        const left=r.duration ? Math.max(1,Math.round((r.duration-r.position)/60)) : 0;
        row.append(card(r.movie,r.source,{prefix:'resume',autoplay:true,progress:r.duration ? r.position/r.duration : .04,
          sub:[r.episode && r.episode!=='正片' ? r.episode : '',left ? '剩余 '+left+' 分钟' : '看到 '+stamp(r.position)].filter(Boolean).join(' · ')}));
      }
      main.append(block);
    }
    const slots=shelves.map(def=>{
      const {block,row,heading}=shelfBlock(def.title);
      for(let i=0;i<8;i++) {const ghost=el('div','card ghost');ghost.append(el('span','art'));row.append(ghost);}
      main.append(block);
      return {def,block,row,heading};
    });
    const favorites=savedFavorites().slice(0,20);
    if(favorites.length) {
      const {block,row}=shelfBlock('我的收藏');
      favorites.forEach(r=>row.append(card(r.movie,r.source,{prefix:'fav'})));
      main.append(block);
    }
    function feature(data) {
      const featured=heroReady || !data ? [] : data.items.filter(m=>m.rating).slice(0,5);
      if(featured.length) {heroReady=true;mountHero(hero,featured);}
    }
    function fill(slot,data) {
      if(!data || !data.items.length) {slot.block.remove();return;}
      const cards=document.createDocumentFragment();
      if(data.asOf && slot.def.ranked)slot.heading.append(el('small','',data.asOf+' 更新'));
      data.items.slice(0,20).forEach((m,i)=>cards.append(card(m,discoverySource,{prefix:slot.def.key,ranked:slot.def.ranked,rank:i+1})));
      const all=button('',()=>{
        chosen[slot.def.tab]=slot.def.view;
        const group=groups[slot.def.tab].find(v=>v.id===slot.def.view);
        if(Object.keys(slot.def.values).length)choose(group,slot.def.values);
        switchTab(slot.def.tab,'first');
      },'all-'+slot.def.key,'card more');
      const face=el('span','art');face.append(el('span','','查看全部'));all.append(face);
      cards.append(all);slot.row.replaceChildren(cards);
      if(slot.def.key===shelves[0].key)feature(data);
      settle();
      if(options.boot && !restored && heroReady && canRestore(prior)) {restored=true;focus(focusKey('hero-play'),true);}
    }
    const fresh=key=>{const hit=shelfCache.get(key);return hit && Date.now()-hit.at<20*60000 ? hit : null;};
    const waiting=[];
    for(const slot of slots) {
      const hit=fresh(slot.def.key);
      if(hit)fill(slot,hit); else waiting.push(slot);
    }
    settle();
    if(options.scroll && !restored)main.scrollTop=options.scroll;
    let failures=0;
    Library.pool(waiting,3,async slot=>{
      let data=null;
      try {
        const reply=await api('discover',{section:slot.def.section,values:slot.def.values,page:1});
        data={items:reply.items || [],asOf:reply.asOf || '',at:Date.now()};
        shelfCache.set(slot.def.key,data);
      } catch (_) {failures++;}
      if(token!==version)return;
      fill(slot,data);
    }).then(()=>{
      if(token!==version)return;
      // Without today's film list, the first shelf that did arrive takes the stage.
      for(const slot of slots)feature(shelfCache.get(slot.def.key));
      if(!heroReady)hero.remove();
      else if(options.boot && !restored && canRestore(prior)) {restored=true;focus(focusKey('hero-play'),true);}
      if(failures===slots.length && !resume.length && !favorites.length) {
        main.append(notice('暂时无法读取今日片单。',()=>draw()));
        if(canRestore(prior))focus(focusKey('retry'));
      }
    });
  }

  // ---------- Film, series and variety ----------
  function drawBrowse(options,token) {
    const group=groups[tab], view=group.find(v=>v.id===chosen[tab]) || group[0];
    const bar=el('div','toolbar');bar.dataset.reveal='top';
    const tabs=el('div','segmented');tabs.setAttribute('data-enter','');
    for(const item of group) {
      const b=button(item.name,()=>{chosen[tab]=item.id;draw({key:'view-'+item.id});},'view-'+item.id);
      b.setAttribute('aria-pressed',String(item.id===view.id));tabs.append(b);
    }
    const note=el('span','note');
    bar.append(tabs,note);main.append(bar);
    const facets=facetBar(view,key=>draw({key}));
    if(facets)main.append(facets);
    const early=focusKey(options.key);
    if(early)focus(early,true);
    const values=valuesOf(view), ranked=view.section.startsWith('rank_list');
    drawFeed({key:JSON.stringify([view.id,values]),id:m=>m.id,
      load:page=>api('discover',{section:view.section,values,page}),
      render:m=>card(m,discoverySource,{ranked}),
      onPaint:feed=>{note.textContent=feed.asOf ? '片单更新于 '+feed.asOf : '';},
      empty:'没有符合这些条件的节目。'},options,token);
  }

  // ---------- The combined library and search ----------
  function drawCatalogue(options,token) {
    const isSearch=tab==='search', mode=tab, region=isSearch ? search : library;
    const filters=isSearch ? {} : valuesOf(libraryView);
    const term=isSearch ? search.query : '', key=JSON.stringify([term,filters]);
    if(!catalogs[mode] || catalogs[mode].key!==key) {
      catalogs[mode]?.session.stop();
      const ordered=[...registry.sites].sort((a,b)=>Number(b.id===site)-Number(a.id===site));
      catalogs[mode]={key,session:Library.library(ordered,term,filters,api)};
      region.page=1;
    }
    const session=catalogs[mode].session, prior=document.activeElement;
    const grid=el('div','grid'), tail=el('div','tail');
    main.append(grid,tail);
    let shown=0, restored=false;
    const frames=new Set();
    function paint() {
      if(token!==version)return;
      const current=session.state(region.page), list=session.upTo(region.page), before=document.activeElement;
      for(const o of session.origins)if(o.total!==null)sourceTotals.set(o.site.id,o.total);
      const batch=document.createDocumentFragment();
      for(;shown<list.length;shown++) {
        const item=list[shown], tile=card(item,item.source,{prefix:mode});
        batch.append(tile);frames.add(tile.firstElementChild);
      }
      if(batch.firstChild)grid.append(batch);
      // A later source may bring a better poster for a title that is already on screen.
      for(const frame of frames)if(!Posters.refresh(frame))frames.delete(frame);
      const waiting=session.origins.filter(o=>!o.done && !o.error && o.cursor===null).length, failed=current.failed.length;
      const short=list.length<region.page*Library.pageSize;
      tail.replaceChildren();
      if(current.busy)tail.append(el('i','spinner'),el('span','',waiting ? '正在汇集片源，还有 '+waiting+' 个待响应…' : '正在读取更多节目…'));
      else {
        const message=!list.length ? (current.more ? '这批节目里没有符合条件的条目' : failed ? '已响应的片源中没有找到节目' : '没有找到符合条件的节目') :
          !current.more && !failed && list.length>18 ? '已经到底了' : '';
        if(message)tail.append(el('span','',message));
        if(current.more && short)tail.append(button('继续检索',()=>session.fill(region.page,true),'continue'));
        if(failed)tail.append(el('span','',failed+' 个片源暂未响应'),button('重试',()=>{session.retry();session.fill(region.page,true);},'retry'));
      }
      if(before && before!==document.body && !before.isConnected && canRestore(before))focus(focusKey(before.dataset.key) || grid.lastElementChild,true);
      if(!restored) {
        const goal=focusKey(options.key) || (options.key==='first' ? grid.querySelector('button') : null);
        if(goal) {
          restored=true;
          if(canRestore(prior)) {if(options.scroll)main.scrollTop=options.scroll;focus(goal,true);}
        } else if(!current.busy && !current.more)restored=true;
      }
    }
    nearEnd=()=>{
      const current=session.state(region.page);
      if(current.busy)return;
      if(current.next || current.more && session.upTo(region.page).length>=region.page*Library.pageSize) {
        region.page++;session.fill(region.page).catch(()=>{});paint();
      }
    };
    let paintFrame=0;
    const unsubscribe=session.watch(()=>{
      if(!paintFrame)paintFrame=requestAnimationFrame(()=>{paintFrame=0;paint();});
    });
    unwatch=()=>{unsubscribe();cancelAnimationFrame(paintFrame);};
    paint();session.fill(region.page).catch(()=>{});
  }
  function drawLibraryPage(options,token) {
    const facets=facetBar(libraryView,key=>draw({key}));
    const origins=button(registry.sites.length+' 个片源',()=>showSources(origins),'origins','chip trailing');
    facets.append(origins);facets.classList.add('leading');
    main.append(facets);
    const early=focusKey(options.key);
    if(early)focus(early,true);
    drawCatalogue(options,token);
  }
  function drawSearch(options,token) {
    const form=el('form','query-form'), field=el('input');form.dataset.reveal='top';
    field.type='search';field.maxLength=80;field.placeholder='搜索电影、剧集、综艺';field.setAttribute('aria-label','片名');
    field.id='query';field.dataset.key='query';field.value=search.draft;
    field.oninput=()=>{search.draft=field.value;};
    const submit=button('搜索',null,'submit','primary');submit.type='submit';
    function run(text) {
      search.draft=text;search.query=text.trim();
      if(search.query) {
        const recent=[search.query,...readSaved('searches',[]).filter(v=>v!==search.query)].slice(0,10);
        store('searches',recent);
      }
      field.blur();draw({key:'first'});
    }
    form.onsubmit=e=>{e.preventDefault();run(field.value);};
    form.append(field,submit);main.append(form);
    if(search.query) {drawCatalogue(options,token);return;}
    const saved=readSaved('searches',[]), recent=Array.isArray(saved) ? saved.filter(v=>typeof v==='string').slice(0,10) : [];
    const popular=[...new Set(['hot_gaia','tv_hot','show_hot'].flatMap(k=>(shelfCache.get(k)?.items || []).slice(0,6).map(m=>m.title)))];
    function suggest(heading,words,extra) {
      if(!words.length)return;
      const block=el('section','suggest'), wrap=el('div','wrap');
      words.forEach((word,i)=>wrap.append(button(word,()=>run(word),heading+'-'+i,'chip')));
      if(extra)wrap.append(extra);
      block.append(el('h2','',heading),wrap);main.append(block);
    }
    suggest('最近搜索',recent,recent.length ? button('清除记录',()=>{store('searches',[]);draw();},'clear-searches','chip') : null);
    suggest('大家在看',popular);
    if(options.key!=='stay')focus(field);
  }

  // ---------- History and favourites ----------
  function drawMine(options) {
    const bar=el('div','toolbar');bar.dataset.reveal='top';
    const tabs=el('div','segmented');tabs.setAttribute('data-enter','');
    for(const item of [{id:'history',name:'观看历史'},{id:'favorites',name:'我的收藏'}]) {
      const b=button(item.name,()=>{chosen.mine=item.id;draw({key:'view-'+item.id});},'view-'+item.id);
      b.setAttribute('aria-pressed',String(item.id===chosen.mine));tabs.append(b);
    }
    bar.append(tabs);main.append(bar);
    const model=window.GarageVaultPlatform?.tvModel;
    if(model) {
      const label=()=>'播放机型 · '+model.label();
      const settings=button(label(),()=>showPicker('播放机型',model.options,model.mode(),settings,id=>{
        model.select(id);settings.textContent=label();
      }),'playback-model','chip');
      bar.append(settings);
    }
    const history=chosen.mine==='history', items=history ? historyItems() : savedFavorites();
    if(items.length) {
      const note=el('span','note');
      const clear=button(history?'清空历史':'清空收藏',()=>confirmSheet(history?'清空全部观看历史？':'清空全部收藏？','清空',clear,()=>{
        store(history?'history':'favorites',[]);draw({key:'view-'+chosen.mine});
      }),'clear','chip');
      note.append(clear);bar.append(note);
      const grid=el('div','grid');
      for(const r of items) {
        const origin=label(registry.sites,r.source);
        if(!history) {grid.append(card(r.movie,r.source,{prefix:'fav'}));continue;}
        const state=r.ended ? '已看完' : r.position>5 ? '看到 '+stamp(r.position) : '';
        grid.append(card(r.movie,r.source,{prefix:'history',progress:r.ended ? 1 : r.duration ? r.position/r.duration : 0,
          sub:[r.episode && r.episode!=='正片' ? r.episode : '',state,origin].filter(Boolean).join(' · ')}));
      }
      main.append(grid);
    } else main.append(notice(history ? '还没有观看记录。' : '还没有收藏。打开任意节目，选择「收藏」即可保存在这里。'));
    if(options.scroll)main.scrollTop=options.scroll;
    const goal=focusKey(options.key) || (options.key==='first' ? main.querySelector('.card') : null);
    if(goal)focus(goal,true);
  }

  // ---------- Live television ----------
  function openChannel(list,index) {
    const channel=list[index];
    player.open({title:channel.name,source:[label(registry.live,liveSite),live.group].filter(Boolean).join(' · '),urls:channel.urls,live:true,
      onStep:step=>openChannel(list,(index+step+list.length)%list.length),
      onClose:()=>focus(focusKey('channel-'+index))});
  }
  function drawLive(options,token) {
    const bar=el('div','toolbar');bar.dataset.reveal='top';
    if(registry.live.length>1) {
      const tabs=el('div','segmented');tabs.setAttribute('data-enter','');
      for(const item of registry.live) {
        const b=button(item.name,()=>{liveSite=item.id;live.group='';store('live',item.id);draw({key:'view-'+item.id});},'view-'+item.id);
        b.setAttribute('aria-pressed',String(item.id===liveSite));tabs.append(b);
      }
      bar.append(tabs);
    } else bar.append(el('h1','','直播'));
    main.append(bar);
    const chips=el('div','facets h-scroll');chips.dataset.reveal='top';chips.setAttribute('data-enter','');
    main.append(chips);
    const early=focusKey(options.key);
    if(early)focus(early,true);
    function groupChips(data) {
      if(chips.childElementCount)return;
      for(const name of data.groups) {
        const key='group-'+name;
        const b=button(name,()=>{live.group=name;draw({key});},key,'chip');
        b.setAttribute('aria-pressed',String(name===data.group));chips.append(b);
      }
      const goal=focusKey(options.key);
      if(goal && canRestore(early))focus(goal,true);
    }
    const key=group=>JSON.stringify(['live',liveSite,group]);
    const known=feeds.get(key(live.group));
    if(known && known.groups)groupChips(known);
    drawFeed({key:key(live.group),id:m=>m.name,gridClass:'channel-grid',
      load:page=>api('livePage',{source:liveSite,group:live.group,page}),
      onData:(data,feed)=>{
        feed.groups=data.groups;feed.group=data.group;
        if(!live.group) {live.group=data.group;feeds.set(key(data.group),feed);}
        groupChips(data);
      },
      render:(m,i,feed)=>{
        const tile=button('',()=>openChannel(feed.items,i),'channel-'+i,'channel');
        tile.append(el('b','',String(i+1)),el('span','',m.name));
        return tile;
      },
      empty:'这份频道表暂时没有可用的频道。'},options,token);
  }

  function draw(options={}) {
    if(unwatch) {unwatch();unwatch=null;}
    if(detailView) {drawDetail();return;}
    const token=++version;
    clearMain();updateHeader();
    if(tab==='home')drawHome(options,token);
    else if(groups[tab])drawBrowse(options,token);
    else if(tab==='library')drawLibraryPage(options,token);
    else if(tab==='search')drawSearch(options,token);
    else if(tab==='mine')drawMine(options);
    else drawLive(options,token);
  }

  // ---------- A title's page ----------
  function openDetail(source, movie, key, autoplay) {
    catalogScroll=main.scrollTop;returnFocus=key;
    if(unwatch) {unwatch();unwatch=null;}
    const view={source,movie,autoplay:!!autoplay,data:null,choices:new Map(),checked:new Set(),failed:new Set(),blocked:new Set(),detailErrors:new Map(),
      serial:0,trackIndex:0,episodePage:0,manual:'',starting:null};
    detailView=view;
    view.quality=window.GarageVaultSourceChoice(api,()=>detailView===view,()=>view.checked.size===registry.sites.length,()=>refreshQuality(view));
    drawDetail();
  }
  function exitDetail() {
    detailView=null;draw({key:returnFocus,scroll:catalogScroll});
  }
  function editionKey(source,id) {return source+'/'+id;}
  function addEdition(view,source,id,title) {
    if(!activeSource(source))return;
    const key=editionKey(source,id);
    if(!view.choices.has(key) && !view.blocked.has(key)) {
      const choice={source,id,title};view.choices.set(key,choice);view.quality.add(key,choice);
    }
  }
  function resumeLines(view,lines) {
    const h=view.resume;
    if(!h || view.manual || view.quality.episode!==h.episode)return lines;
    const savedKey=editionKey(h.source,h.movie.id);
    const edition=h.edition || lines.find(l=>l.key===savedKey && l.name===h.track)?.edition;
    if(edition)return lines.filter(l=>l.key===savedKey && l.edition===edition);
    return lines.filter(l=>!l.edition || l.key===savedKey);
  }
  function activeLine(view) {
    return view.data ? view.quality.ranked(view.active).find(l=>l.key===view.active && l.track===view.trackIndex) : null;
  }
  function paintMeta(view) {
    const m=view.movie, d=view.data || {};
    const parts=[d.year || m.year,d.area || m.area,d.kind || m.kind].filter(Boolean);
    const line=activeLine(view);
    const badges=line && !line.failed && !line.unsupported ? qualityBadges(line.quality) : [];
    const signature=JSON.stringify([parts,badges]);
    if(view.metaSignature===signature)return;
    view.metaSignature=signature;
    metaLine(view.meta,m,parts,badges);
  }
  function refreshQuality(view) {
    if(detailView!==view || !view.status)return;
    fillProviders(view);
    if(!view.data || view.loading || view.starting || player.isOpen() || view.manual==='track' || !view.quality.complete())return;
    const ranked=resumeLines(view,view.quality.ranked(view.active));
    const best=ranked.find(l=>!l.failed && !l.unsupported && !view.detailErrors.has(l.key) && (!view.manual || l.key===view.active));
    if(!best)return;
    // Keep the episode under the remote stable while the viewer is navigating.
    if(view.playback.contains(document.activeElement))return;
    if(best.key!==view.active){selectEdition(view,best.key);return;}
    if(best.track!==view.trackIndex) {
      const refocus=view.playAction.contains(document.activeElement)?'play':null;
      view.trackIndex=best.track;view.episodePage=Math.floor(best.episode/episodesPerPage);renderPlayback(view,refocus);
    }
  }
  function fillProviders(view) {
    if(detailView!==view || !view.list?.isConnected)return;
    const counts=new Map(), numbers=new Map(), qualities=new Map();
    for(const line of view.quality.ranked(view.active))if(!qualities.has(line.key))qualities.set(line.key,line);
    for(const c of view.choices.values())counts.set(c.source,(counts.get(c.source) || 0)+1);
    const settled=view.quality.complete();
    for(const [key,choice] of view.choices) {
      let b=view.nodes.get(key);
      if(!b) {
        b=button('',()=>{view.manual='source';view.starting=null;view.playError='';selectEdition(view,key,true);},'provider-'+key,'provider');
        view.nodes.set(key,b);view.list.append(b);
      }
      const number=(numbers.get(choice.source) || 0)+1;numbers.set(choice.source,number);
      const head=label(registry.sites,choice.source)+(counts.get(choice.source)>1 ? ' · 版本 '+number : '');
      const q=qualities.get(key);
      const tail=view.detailErrors.has(key) ? '未能读取，可重试' : q && q.unsupported ? '超出电视规格' : q && q.failed ? '线路暂无响应' :
        q && q.quality ? qualityBadges(q.quality).slice(0,3).join(' · ') || q.quality.split(' · ')[0] : settled ? '规格未确认' : '正在比较…';
      if(b.dataset.text!==head+'|'+tail) {
        b.dataset.text=head+'|'+tail;b.replaceChildren(el('strong','',head),el('small','',tail));
      }
      if(choice.title)b.title=choice.title;
      b.setAttribute('aria-pressed',String(key===view.active));
    }
    for(const [key,b] of view.nodes)if(!view.choices.has(key)) {b.remove();view.nodes.delete(key);}
    const autoText=view.manual ? '恢复'+autoQualityLabel : autoQualityLabel+' · 已开启';
    if(view.auto.lastChild.textContent!==autoText)view.auto.lastChild.textContent=autoText;
    view.auto.classList.toggle('on',!view.manual);
    const left=registry.sites.length-view.checked.size, failed=view.failed.size;
    const active=activeLine(view), origin=view.playSource ? label(registry.sites,view.playSource) : '';
    const mode=view.starting ? '正在选择播放线路…' : view.manual ? '已手动选择'+(origin ? ' '+origin : '') : !view.choices.size ? '' : !settled ? '正在比较各片源的画质…' :
      active?.quality && !active.failed && !active.unsupported ? '已按'+autoQualityLabel+'选用 '+origin+(active.adaptive ? ' · 自适应' : '')+(active.marked ? ' · 画质为片源标注' : '') : '已选用 '+origin+' · 规格未确认';
    view.status.textContent=[view.playError || mode,view.choices.size ? '找到 '+counts.size+' 个片源' : left ? '正在匹配片源…' : '暂未找到可播放的片源',
      left && view.choices.size ? '还有 '+left+' 个待查询' : '',failed ? failed+' 个暂未响应' : ''].filter(Boolean).join(' · ');
    view.retry.hidden=!failed || left>0;
    view.providers.hidden=!view.choices.size && !failed;
    paintMeta(view);
  }
  async function selectEdition(view,key,manual=false) {
    if(detailView!==view || !view.choices.has(key))return;
    if(key===view.active && view.data){refreshQuality(view);return;}
    const oldFocus=document.activeElement, keepPlay=view.playAction.contains(oldFocus);
    const sequence=++view.serial, choice=view.choices.get(key);
    view.active=key;view.detailErrors.delete(key);view.data=null;view.loading=true;view.trackIndex=0;view.episodePage=0;view.playAction.replaceChildren();
    view.playback.hidden=false;view.playback.replaceChildren(el('p','source-status','正在读取 '+label(registry.sites,choice.source)+' 的线路…'));fillProviders(view);
    try {
      const data=await api('detail',{source:choice.source,id:choice.id});
      if(detailView!==view || view.serial!==sequence)return;
      const playable=data.tracks.filter(t=>t.episodes.length);
      if(!playable.length) {view.blocked.add(key);throw Error('这份节目资料没有播放线路。');}
      view.data={...data,tracks:playable};view.playSource=choice.source;
      const previous=historyItems().find(r=>r.source===choice.source && String(r.movie.id)===String(data.id) && !r.ended);
      if(view.quality.episode===undefined) {
        view.firstEpisode=view.resume?.episode || playable[0].episodes[0].label;
        view.quality.forEpisode(view.firstEpisode);
      }
      const retiredResume=view.resume && !activeSource(view.resume.source);
      if(retiredResume && !playable.some(t=>t.episodes.some(e=>e.label===view.resume.episode))) {
        await view.quality.wait(5500,key);
        if(detailView!==view || view.serial!==sequence)return;
      }
      view.loading=false;
      const best=resumeLines(view,view.quality.ranked(key)).find(l=>l.key===key && !l.failed && !l.unsupported);
      view.trackIndex=best?best.track:Math.max(0,previous?playable.findIndex(t=>t.name===previous.track):0);
      const savedEpisode=best?best.episode:previous ? playable[view.trackIndex].episodes.findIndex(e=>e.label===previous.episode) : -1;
      view.episodePage=Math.floor(Math.max(0,savedEpisode)/episodesPerPage);
      const canResume=renderPlayback(view);
      fillProviders(view);
      if(!manual && (canRestore(view.back) || keepPlay && canRestore(oldFocus)))focus(focusKey('play'),true);
      if(view.autoplay) {
        view.autoplay=false;
        const start=focusKey('play');
        if(start && (!retiredResume || canResume))start.click();
      }
      refreshQuality(view);
    } catch(e) {
      if(detailView!==view || view.serial!==sequence)return;
      view.loading=false;view.active='';
      if(view.blocked.has(key)){view.choices.delete(key);view.quality.remove(key);}else view.detailErrors.set(key,e.message);
      view.playback.replaceChildren(el('p','source-status',label(registry.sites,choice.source)+' · '+e.message));
      const other=[...view.choices.keys()].find(k=>!view.detailErrors.has(k));
      fillProviders(view);if(other && !manual)selectEdition(view,other);
    }
  }
  async function findEditions(view,sites) {
    const m=view.movie, isDiscovery=view.source===discoverySource;
    await Library.pool(sites,6,async origin=>{
      if(detailView!==view)return;
      try {
        const result=await api('editions',{source:origin.id,subject:isDiscovery?m.id:m.subject || '',title:m.title,year:m.year,
          family:isDiscovery ? '' : m.family || ''},view.editionCancels);
        if(detailView!==view)return;
        for(const row of result.items)if(row.match && row.playable)addEdition(view,origin.id,row.id,row.title);
        if(result.partial)view.failed.add(origin.id);else view.failed.delete(origin.id);
      } catch(_){if(detailView===view)view.failed.add(origin.id);}
      if(detailView!==view)return;
      view.checked.add(origin.id);view.quality.notify();
      if(!view.active && !view.loading){const key=[...view.choices.keys()].find(k=>!view.detailErrors.has(k));if(key)selectEdition(view,key);}
    });
  }
  function drawDetail() {
    const view=detailView, m=view.movie, isDiscovery=view.source===discoverySource;
    ++version;clearMain();updateHeader();
    const editionCancels=new Set();view.editionCancels=editionCancels;
    cleanups.push(()=>{for(const cancel of editionCancels)cancel();});
    const page=el('div','detail');main.append(page);
    view.back=action('back','返回',exitDetail,'detail-back','back-link');
    const hero=el('div','detail-hero');hero.dataset.reveal='top';
    const copy=el('div','detail-copy'), art=el('div','detail-art');
    const frame=artwork(m,view.source);art.append(frame);backdrop.select(features.get(frame));
    view.eyebrow=el('p','eyebrow',m.family || (isDiscovery ? '' : m.kind) || '');
    view.meta=el('p','meta');view.metaSignature='';
    view.synopsis=el('p','synopsis');view.credits=el('dl','credits');view.credits.hidden=true;
    view.synopsisToggle=action('info','简介',()=>showReading(view),'synopsis');view.synopsisToggle.hidden=true;
    const actions=el('div','actions');view.playAction=el('span');view.playAction.style.display='contents';
    actions.append(view.playAction,favoriteButton(view.source,m),view.synopsisToggle);
    view.status=el('p','source-status');view.status.setAttribute('role','status');
    copy.append(view.eyebrow,el('h1','',m.title),view.meta,view.synopsis,view.credits,actions,view.status);
    hero.append(copy,art);
    if(window.GarageVaultPlatform?.mountDetailBanner)cleanups.push(window.GarageVaultPlatform.mountDetailBanner(page,view.back,hero));
    else page.append(view.back,hero);
    view.playback=el('section','section playback-section');view.playback.dataset.reveal='';view.playback.hidden=true;
    view.providers=el('section','section');view.providers.dataset.reveal='';view.providers.hidden=true;
    view.list=el('div','strip h-scroll');view.list.setAttribute('data-enter','');view.nodes=new Map();
    view.auto=button('',()=>{view.manual='';view.playError='';view.starting=null;refreshQuality(view);},'auto-quality','provider');
    view.auto.append(el('strong','','自动'),el('small','',autoQualityLabel));
    view.list.append(view.auto);
    view.retry=button('重试未响应的片源',()=>{
      const failed=registry.sites.filter(s=>view.failed.has(s.id));
      failed.forEach(s=>view.checked.delete(s.id));fillProviders(view);findEditions(view,failed);
      focus(view.auto);
    },'retry-providers','chip');view.retry.hidden=true;
    view.providers.append(el('h2','','片源'),view.list,view.retry);
    page.append(view.playback,view.providers);
    paintMeta(view);
    const resume=historyItems().find(r=>unfinished(r) && sameSaved(view.source,m,r));
    view.resume=resume;
    if(resume)addEdition(view,resume.source,resume.movie.id,m.title);
    if(!isDiscovery) {
      const refs=m.refs || [{source:view.source,id:m.id}];
      for(const r of refs)if(r.playable!==false)addEdition(view,r.source,r.id,m.title);
    }
    fillProviders(view);focus(view.back,true);
    if(view.choices.size)selectEdition(view,view.choices.keys().next().value);
    const preferred=new Set([view.source,site]);
    for(const origin of registry.sites)if(origin.searchable===false)view.checked.add(origin.id);
    fillProviders(view);
    const order=registry.sites.filter(s=>s.searchable!==false).sort((a,b)=>Number(preferred.has(b.id))-Number(preferred.has(a.id)));
    findEditions(view,order);
  }
  // The episode that follows, whichever way round the source lists its episodes.
  function following(entries,index) {
    const number=e=>{const digits=e && String(e.label).match(/\d+/g);return digits ? Number(digits.join('').slice(0,12)) : NaN;};
    const here=number(entries[index]);
    if(Number.isNaN(here))return -1;
    if(number(entries[index+1])>here)return index+1;
    if(number(entries[index-1])>here)return index-1;
    return -1;
  }
  async function startPlayback(view,group,ep,start,key,fromPlayer) {
    if(detailView!==view || view.starting || !view.data) {
      if(fromPlayer && player.isOpen())player.close();
      return;
    }
    const movie=view.data, source=view.playSource, sourceKey=view.active, track=movie.tracks[group], entry=track.episodes[ep];
    const ticket={};view.starting=ticket;view.playError='';
    if(fromPlayer)view.episodePage=Math.floor(ep/episodesPerPage);
    const lines=view.quality.ranked(sourceKey);
    if(!lines.some(l=>l.key===sourceKey && l.track===group && l.episode===ep) && view.quality.episode!==entry.label)
      view.quality.forEpisode(entry.label);
    fillProviders(view);
    await view.quality.wait(view.manual==='track'?500:5500);
    if(detailView!==view || ticket!==view.starting)return;
    if(view.active!==sourceKey) {
      view.starting=null;
      if(fromPlayer && player.isOpen())player.close();
      return;
    }
    let ranked=view.quality.ranked(sourceKey);
    if(start>0)ranked=resumeLines(view,ranked);
    if(view.manual)ranked=ranked.filter(l=>l.key===sourceKey);
    const raw={source,id:movie.id,key:sourceKey,track:group,episode:ep,label:entry.label,name:track.name,
      edition:entry.edition || '',url:entry.url,quality:''};
    const specified=ranked.find(l=>l.key===sourceKey && l.track===group && l.episode===ep);
    const first=view.manual==='track' ? specified || raw :
      ranked.find(l=>!l.failed && !l.unsupported) || ranked.find(l=>!l.unsupported) || (specified?.unsupported && !view.manual ? null : raw);
    if(!first) {
      view.starting=null;view.playError='当前找到的线路均超出电视支持的规格';
      if(fromPlayer && player.isOpen())player.close();
      fillProviders(view);return;
    }
    const options=[], seen=new Set();
    function add(line,url,spare) {
      if(url && !seen.has(url)){seen.add(url);options.push({...line,url,spare:!!spare});}
    }
    add(first,first.url);
    if(view.manual==='track')add(first,first.master,true);
    const compatible=l=>!l.edition && !first.edition || l.key===first.key && l.edition===first.edition;
    for(const l of ranked)if(!l.unsupported && !l.failed && compatible(l))add(l,l.url);
    for(const l of [first,...ranked])if(!l.unsupported && compatible(l))add(l,l.master,true);
    if(compatible(raw) && !specified?.unsupported)add(raw,raw.url);
    // A slow metadata server must not remove existing same-edition fallback tracks.
    if(first.key===sourceKey)for(const [i,t] of movie.tracks.entries()) {
      const e=t.episodes.find(e=>e.label===entry.label && (e.edition || '')===first.edition);
      if(e && !ranked.some(l=>l.key===sourceKey && l.track===i && l.unsupported))add({...raw,track:i,name:t.name},e.url);
    }
    view.starting=null;
    const entries=track.episodes, later=following(entries,ep);
    const jump=i=>startPlayback(view,group,i,0,'episode-'+i,true);
    player.open({title:movie.title+(entries.length>1 ? ' · '+first.label : ''),source:label(registry.sites,first.source),
      reduceBitrateOnStall:adaptivePlayback && view.manual!=='track',
      sources:options.map(l=>label(registry.sites,l.source)),lines:options.map(l=>l.name+(l.spare ? ' · 备用清单' : '')),
      qualities:options.map(l=>l.quality && !l.failed ? (l.adaptive?'自适应上限 ':'')+l.quality:''),urls:options.map(l=>l.url),start,
      // The stream's own figures let the television open an adaptive ladder at its best rung.
      specs:options.map(l=>({adaptive:!!(l.adaptive || l.spare) && !l.failed,bitrate:l.bitrate || 0,
        width:l.marked ? 0 : l.width || 0,height:l.marked ? 0 : l.height || 0})),
      episodes:entries.length>1 ? {labels:entries.map(e=>e.label),index:ep} : null,
      onEpisode:jump,
      next:later>=0 ? {label:entries[later].label,run:()=>jump(later)} : null,
      onAbort:()=>{view.starting=null;},
      onProgress:(pos,duration,ended,index)=>{
        const l=options[index], m=l.key===sourceKey ? movie : {...movie,id:l.id,title:view.movie.title,
          picture:view.movie.picture || movie.picture,subject:(view.source===discoverySource?view.movie.id:view.movie.subject) || movie.subject};
        record(l.source,m,l.label,l.name,pos,duration,ended,l.edition);
      },
      onClose:()=>{
        if(detailView!==view)return;
        view.resume=historyItems().find(r=>unfinished(r) && sameSaved(view.source,view.movie,r));
        renderPlayback(view,key);refreshQuality(view);
      }});
    fillProviders(view);
  }
  function renderPlayback(view,refocus) {
    if(detailView!==view || !view.data)return;
    const m=view.data, origin=view.playSource;
    view.playback.replaceChildren();view.playAction.replaceChildren();
    view.eyebrow.textContent=m.family || view.movie.family || '';
    view.credits.replaceChildren();
    for(const [name,text] of [['导演',m.director],['主演',m.actors]])if(text)view.credits.append(el('dt','',name),el('dd','',text));
    view.credits.hidden=!view.credits.childElementCount;
    if(view.synopsis.textContent!==(m.synopsis || '')) {
      view.synopsis.textContent=m.synopsis || '';
      view.synopsisToggle.hidden=!m.synopsis || view.synopsis.scrollHeight<=view.synopsis.clientHeight+1;
    }
    const previous=view.resume || historyItems().find(r=>String(r.movie.id)===String(m.id) && r.source===origin && !r.ended);
    const current=m.tracks[view.trackIndex];
    const line=previous && view.quality.episode===previous.episode ? view.quality.ranked(view.active).find(l=>l.key===view.active && l.track===view.trackIndex) : null;
    const sameEdition=(e)=>!e.edition && !previous?.edition || previous?.source===origin && String(previous.movie.id)===String(m.id) &&
      (previous.edition ? previous.edition===e.edition : !e.edition || m.tracks.find(t=>t.name===previous.track)?.episodes.some(old=>old.edition===e.edition));
    const savedEpisode=previous ? (line && sameEdition(current.episodes[line.episode])?line.episode:current.episodes.findIndex(e=>e.label===previous.episode && sameEdition(e))) : -1;
    const resume=savedEpisode>=0 && previous.position>5 && (!previous.duration || previous.position+10<previous.duration);
    const firstLine=view.quality.episode===view.firstEpisode && view.quality.ranked(view.active).find(l=>l.key===view.active && l.track===view.trackIndex);
    const manyTracks=m.tracks.length>1, entries=current.episodes, manyEpisodes=entries.length>1;
    const opening=resume ? savedEpisode : firstLine?.episode || 0;
    const play=action('play',resume ? '继续播放' : '播放',()=>startPlayback(view,view.trackIndex,opening,resume?previous.position:0,'play'),'play','primary');
    const hint=[manyEpisodes ? entries[opening].label : '',resume ? stamp(previous.position) : ''].filter(Boolean).join(' · ');
    if(hint)play.append(el('small','',hint));
    view.playAction.append(play);
    view.playback.hidden=!manyTracks && !manyEpisodes;
    if(manyTracks || manyEpisodes) {
      const heading=el('h2','',manyEpisodes ? '选集' : '播放线路');
      if(manyEpisodes)heading.append(el('small','','共 '+entries.length+' 集'));
      view.playback.append(heading);
    }
    if(manyTracks) {
      const lines=el('div','strip h-scroll');lines.setAttribute('data-enter','');view.playback.append(lines);
      m.tracks.forEach((t,i)=>{
        const b=button(t.name,()=>{view.manual='track';view.starting=null;view.playError='';view.trackIndex=i;view.episodePage=0;renderPlayback(view,'track-'+i);fillProviders(view);},'track-'+i,'chip');
        b.setAttribute('aria-pressed',String(i===view.trackIndex));lines.append(b);
      });
    }
    if(manyEpisodes) {
      const pageCount=Math.ceil(entries.length/episodesPerPage);
      view.episodePage=Math.min(view.episodePage,pageCount-1);
      const start=view.episodePage*episodesPerPage, end=Math.min(start+episodesPerPage,entries.length);
      if(pageCount>1) {
        const pager=el('div','strip h-scroll');pager.setAttribute('data-enter','');
        for(let i=0;i<pageCount;i++) {
          const from=i*episodesPerPage+1, to=Math.min((i+1)*episodesPerPage,entries.length);
          const b=button(from+'–'+to,()=>{view.episodePage=i;renderPlayback(view,'group-'+i);},'group-'+i,'chip');
          b.setAttribute('aria-pressed',String(i===view.episodePage));pager.append(b);
        }
        view.playback.append(pager);
      }
      const episodes=el('div','episode-list'+(entries.slice(start,end).some(e=>e.label.length>7) ? ' wide' : ''));
      view.playback.append(episodes);
      entries.slice(start,end).forEach((e,offset)=>{
        const i=start+offset;
        const b=button(e.label,()=>startPlayback(view,view.trackIndex,i,0,'episode-'+i),'episode-'+i);
        if(i===savedEpisode)b.setAttribute('aria-current','true');
        b.title=e.label;episodes.append(b);
      });
    }
    paintMeta(view);
    if(refocus)focus(focusKey(refocus),true);
    return resume;
  }

  // ---------- Remote control ----------
  function goBack() {
    if(player.isOpen()) {player.back();return true;}
    if(!sheet.hidden) {closeFacets();return true;}
    if(!picker.hidden) {closePicker();return true;}
    if(detailView) {exitDetail();return true;}
    const active=document.activeElement;
    // From inside a page, Back first returns to the top bar.
    if(active && active!==main && main.contains(active)) {
      glide(main,0,0);focus(activeTab());return true;
    }
    if(tab!=='home') {switchTab('home');focus(activeTab());return true;}
    return false;
  }
  window.GarageVaultBack=goBack;
  document.addEventListener('mousemove',e=>{
    // A page that scrolls beneath a resting pointer must not steal the remote's focus.
    if(e.screenX===pointerX && e.screenY===pointerY)return;
    pointerX=e.screenX;pointerY=e.screenY;pointer=true;
  });
  document.addEventListener('mouseover',e=>{
    if(!pointer)return;
    const target=e.target.closest && e.target.closest('button');
    if(!target || target.disabled || target===document.activeElement || !scope().contains(target))return;
    try { target.focus({preventScroll:true}); } catch (_) {}
  });
  document.addEventListener('keydown',e=>{
    if(e.isComposing || e.keyCode===229)return;
    const input=e.target instanceof HTMLInputElement;
    const code=e.keyCode || e.which;
    if(code===461 || code===10009 || e.key==='Escape' || (e.key==='Backspace' && !input)) {
      e.preventDefault();
      if(!goBack()) {
        if(window.GarageVaultPlatform?.exit)window.GarageVaultPlatform.exit();
        else window.close();
      }
      return;
    }
    pointer=false;
    if(player.isOpen() && player.handleKey(e)) {e.preventDefault();return;}
    if((code===13 || e.key==='Enter') && input && e.target.form) {
      // The remote's confirm key submits the search without relying on the on-screen keyboard.
      e.preventDefault();
      if(!e.repeat)e.target.form.requestSubmit ? e.target.form.requestSubmit() : e.target.form.dispatchEvent(new Event('submit',{cancelable:true}));
      return;
    }
    if((code===13 || e.key==='Enter') && e.target instanceof HTMLButtonElement) {
      e.preventDefault();
      if(!e.repeat && !e.target.disabled)e.target.click();
      return;
    }
    const direction=({37:'left',38:'up',39:'right',40:'down'})[code] || ({ArrowLeft:'left',ArrowUp:'up',ArrowRight:'right',ArrowDown:'down'})[e.key];
    if(direction && !(input && (direction==='left' || direction==='right'))) {
      e.preventDefault();navigate(direction,e.repeat);
    }
  });
  async function boot() {
    const token=++version;clearMain();updateHeader();
    main.append(notice('正在准备片库…',null,true));
    try {
      const [config,discovery]=await Promise.all([api('sources'),api('discoveryConfig')]);
      if(token!==version)return;
      registry=config;sections=discovery.sections;
      const savedSite=readSaved('source',''), savedLive=readSaved('live','');
      site=activeSource(savedSite) ? savedSite : registry.defaultSource;
      liveSite=registry.live.some(s=>s.id===savedLive) ? savedLive : registry.live[0].id;
      focus(activeTab());
      draw({boot:!booted});booted=true;
    } catch(error) {
      if(token!==version)return;
      main.replaceChildren(notice(error.message,boot));focus(focusKey('retry'));
    }
  }
  boot();
})();
