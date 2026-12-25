(() => {
  const $ = (s, root=document) => root.querySelector(s), $$ = (s, root=document) => [...root.querySelectorAll(s)];
  const REEL_SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  const savedSpeedPref = (key) => { const v = Number(localStorage.getItem(key)); return REEL_SPEED_OPTIONS.includes(v) ? v : 1; };
  const initialWebAccountDevice=localStorage.getItem('pb_web_session_device_id')||'';
  const state = { key: initialWebAccountDevice?(localStorage.getItem('pb_web_session_token')||''):(localStorage.getItem('pb_web_signed_out')==='1'?'':localStorage.getItem('pb_api_key')||''), webAccountDevice: initialWebAccountDevice, device: localStorage.getItem('pb_selected_device') || '', devices: [], page: 'feed', prefix: '', shared: [], source: '', feedOffset: 0, feedItems: [], feedTotal: 0, feedGeneration: 0, feedDeviceFilter: null, feedSearchQuery: '', feedSortField: localStorage.getItem('pb_feed_sort_field')||'date', feedSortDir: localStorage.getItem('pb_feed_sort_dir')||'desc', feedSortMenuOpen: false, feedObserver: null, reels: [], reelAuthorFilter: null, reelCaptionFilter: null, customReels: null, reelsOffset: 0, reelsHasMore: false, reelsLoading: false, collectionLoadPromise: null, reelSeed: Date.now(), reelSaved: false, reelShelf: 'feed', reelLibraryIndex: -1, reelSection: localStorage.getItem('pb_reel_section')||'for-you', reelAutoScroll: localStorage.getItem('pb_reel_auto_scroll')==='true', reelAdvancePending: false, reelFullscreenPlayback: null, reelMuted: localStorage.getItem('pb_reel_muted') !== 'false', reelPlaybackRate: savedSpeedPref('pb_reel_speed'), videoPlaybackRate: savedSpeedPref('pb_video_speed'), reelObserver: null, collectionObserver: null, reelListeners: new WeakSet(), reelWatch: new WeakMap(), activeVideo: null, mediaUrls: new Map(), uploadBusy: false, memoryMode: 'today', rouletteLoading: false, flashbackItems: [], flashbackIndex: 0, flashbackLoading: false, flashbackError: '', placeNameRun: 0, quizItems: [], quizIndex: 0, quizScore: 0, quizAnswered: false, recentMemoryDays: [], recentDaysLimit: 3, recentExpandedDays: new Set(), freeupCandidates: [], freeupLimit: 80, selecting: false, selectedFiles: [], selectedFolders: new Set(), excludedFolders: new Set(), lastSelectedIndex: -1, librarySearchQuery: '', libraryMissingOnly: false, libraryActionBusy: false, libraryLoadSeq: 0, libraryTreeOpen: false, libraryView: localStorage.getItem('pb_lib_view')||'grid', librarySort: localStorage.getItem('pb_lib_sort')||'date-desc', libraryShareContext: null, repostContext: null, viewerItems: [], viewerIndex: 0, viewerZoom: 1, galleries: new Map(), gallerySeq: 0, libraryBrowseCache: new Map(), libraryExpanded: new Set(), libraryFileLimit: 72, libraryFiles: [], sharedBrowseCache: new Map(), sharedExpanded: new Set(), libraryCategory: 'all', storyItems: [], storyIndex: 0, storyTimer: null, storyProgressRaf: null, storyStartTime: 0, storyPaused: false, storyMuted: true, rewindYear: new Date().getFullYear(), rewindMonth: '', rewindStatus: null, rewindPollTimer: null, wrappedYear: new Date().getFullYear(), feedPostVideos: /** @type {any[]} */ ([]), feedPostFiles: /** @type {any[]} */ ([]), feedPostDownloading: false, uploadCancelled: false };
  const reelControlTimers = new WeakMap();
  let reelHoldSession = null;
  let suppressReelClickUntil = 0;
  let suppressReelClickCard = null;
  let lastReelPointerType = '';
  const REEL_HOLD_DELAY_MS = 280;
  let reactorsDialogRequest = 0;
  let reactorsDialogData = { reactions: [], counts: {}, filter: 'all' };
  const themeIcon = type => type === 'moon'
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.2 15.3A8.4 8.4 0 0 1 8.7 3.8 8.5 8.5 0 1 0 20.2 15.3Z"/><path d="M16 3v3m-1.5-1.5h3"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>';
  function applyTheme(theme) {
    const preference = ['light', 'dark', 'system'].includes(theme) ? theme : 'dark';
    const selected = preference === 'system'
      ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : preference;
    document.documentElement.dataset.theme = selected;
    document.documentElement.style.colorScheme = selected;
    const icon = $('#theme-icon'), label = $('#theme-label'), button = $('#theme-toggle');
    if (icon) icon.innerHTML = themeIcon(selected === 'light' ? 'moon' : 'sun');
    if (label) label.textContent = preference === 'system' ? 'System theme' : selected === 'light' ? 'Dark theme' : 'Light theme';
    if (button) {
      button.setAttribute('aria-label', `Theme: ${preference}. Activate to change theme`);
      button.setAttribute('aria-pressed', String(selected === 'light'));
    }
    const loginIcon = $('#login-theme-icon'), loginLabel = $('#login-theme-label'), loginButton = $('#login-theme-toggle');
    if (loginIcon) loginIcon.innerHTML = themeIcon(selected === 'light' ? 'moon' : 'sun');
    if (loginLabel) loginLabel.textContent = preference === 'system' ? 'System theme' : selected === 'light' ? 'Dark theme' : 'Light theme';
    if (loginButton) {
      loginButton.setAttribute('aria-label', `Theme: ${preference}. Activate to change theme`);
      loginButton.setAttribute('aria-pressed', String(selected === 'light'));
    }
    const settingsTheme = $('#settings-theme');
    if (settingsTheme) settingsTheme.value = preference;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = selected === 'light' ? '#f3f5f8' : '#11151c';
  }
  applyTheme(localStorage.getItem('pb_theme') || 'dark');
  window.addEventListener('storage', event => {
    if (event.key === 'pb_theme' && event.newValue) applyTheme(event.newValue);
  });
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => {
    if (localStorage.getItem('pb_theme') === 'system') applyTheme('system');
  });
  if(state.webAccountDevice&&!state.key){localStorage.removeItem('pb_web_session_device_id');state.webAccountDevice=''}
  window.addEventListener('storage',event=>{
    if(event.key==='pb_web_session_device_id'&&event.newValue&&event.newValue!==state.webAccountDevice)location.reload();
    if(event.key==='pb_web_session_device_id'&&!event.newValue&&state.webAccountDevice)location.reload();
    if(event.key==='pb_web_signed_out'&&event.newValue==='1')location.reload();
  });
  const titles = {home:'Overview',feed:'Feed',reels:'Reels',library:'Your library',backup:'Back up files',memories:'Memories',trips:'Places & trips',notifications:'Notifications',freeup:'Free up space',activity:'Backup activity',settings:'Settings'};
  const content = $('#content');
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const itemSizeLabel = it => {const size=[it?.size,it?.file_size,it?.size_bytes,it?.bytes].map(Number).find(value=>Number.isFinite(value)&&value>0);return size?nice(size):''};
  const itemDetails = it => [itemSizeLabel(it),it?.modified_time?when(it.modified_time):''].filter(Boolean).join(' · ');
  const nice = n => {n=Number(n||0); if(n<1024)return `${n} B`;const u=['KB','MB','GB','TB'];let i=-1;do{n/=1024;i++}while(n>=1024&&i<u.length-1);return `${n.toFixed(n>=10?0:1)} ${u[i]}`};
  const formatMediaTime = value => {const sec=Number(value);if(!Number.isFinite(sec)||sec<0)return '0:00';return `${Math.floor(sec/60)}:${String(Math.floor(sec%60)).padStart(2,'0')}`};
  const reelControlIcon = (kind,paused=false,muted=true) => {const paths={pause:'<path d="M8 5v14M16 5v14"/>',play:'<path d="m8 5 12 7-12 7z"/>',mute:'<path d="M11 5 6 9H3v6h3l5 4zM16 9l5 6m0-6-5 6"/>',sound:'<path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7m3-10a9 9 0 0 1 0 13"/>',fullscreen:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',autoScroll:'<path d="m7 8 5-5 5 5M12 3v8M7 16l5 5 5-5M12 21v-8"/>'};const path=kind==='toggle'?(paused?paths.play:paths.pause):kind==='mute'?(muted?paths.mute:paths.sound):kind==='autoScroll'?paths.autoScroll:paths.fullscreen;return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`};
  const formatReelSpeed = rate => `${Number(rate)||1}×`;
  const applyReelPlaybackRate = (video, rate = state.reelPlaybackRate) => {
    if (!video) return;
    const target = Number.isFinite(Number(rate)) && Number(rate) > 0 ? Number(rate) : 1;
    try {
      video.defaultPlaybackRate = target;
      video.playbackRate = target;
      if ('preservesPitch' in video) video.preservesPitch = true;
    } catch {}
  };
  const effectiveReelRateForVideo = video => (reelHoldSession?.active && reelHoldSession.video === video) ? 2 : state.reelPlaybackRate;
  const syncReelSpeedControls = (rate = state.reelPlaybackRate) => {
    const label = formatReelSpeed(rate);
    document.querySelectorAll('[data-reel-control="speed"]').forEach(btn => {
      btn.textContent = label;
      btn.classList.toggle('active', rate !== 1);
      btn.setAttribute('aria-label', `Playback speed (${label})`);
    });
    document.querySelectorAll('.reel-speed-menu').forEach(menu => {
      menu.querySelectorAll('[data-reel-speed]').forEach(opt => {
        const selected = Number(opt.dataset.reelSpeed) === rate;
        opt.classList.toggle('selected', selected);
        opt.setAttribute('aria-checked', String(selected));
        let chk = opt.querySelector('.reel-speed-check');
        if (selected && !chk) {
          chk = document.createElement('span');
          chk.className = 'reel-speed-check';
          chk.setAttribute('aria-hidden', 'true');
          chk.textContent = '✓';
          opt.appendChild(chk);
        } else if (!selected && chk) {
          chk.remove();
        }
      });
    });
  };
  const setReelPlaybackRate = rate => {
    const next = REEL_SPEED_OPTIONS.includes(Number(rate)) ? Number(rate) : 1;
    state.reelPlaybackRate = next;
    try { localStorage.setItem('pb_reel_speed', String(next)); } catch {}
    document.querySelectorAll('.reel-card video').forEach(video => {
      if (reelHoldSession?.active && reelHoldSession.video === video) return;
      applyReelPlaybackRate(video, next);
    });
    syncReelSpeedControls(next);
  };
  const closeReelSpeedMenu = (exceptCard = null) => {
    document.querySelectorAll('.reel-card.speed-menu-open').forEach(card => {
      if (exceptCard && card === exceptCard) return;
      card.classList.remove('speed-menu-open');
      card.querySelector('.reel-speed-menu')?.classList.add('hidden');
      card.querySelector('[data-reel-control="speed"]')?.setAttribute('aria-expanded', 'false');
    });
  };
  const isReelClickSuppressed = card => performance.now() < suppressReelClickUntil && (!suppressReelClickCard || suppressReelClickCard === card);
  const startReel2xHold = session => {
    if (!session || session.cancelled || !session.card?.isConnected || !session.video?.isConnected) return;
    if (session.video.paused || session.card.classList.contains('failed')) return;
    session.active = true;
    closeReelSpeedMenu();
    session.card.classList.add('is-fast-forwarding');
    session.card.classList.remove('controls-visible');
    applyReelPlaybackRate(session.video, 2);
  };
  const endReel2xHold = (suppressClick = false) => {
    if (!reelHoldSession) return;
    const session = reelHoldSession;
    reelHoldSession = null;
    session.cancelled = true;
    if (session.timer) clearTimeout(session.timer);
    if (session.active) {
      session.card?.classList.remove('is-fast-forwarding');
      applyReelPlaybackRate(session.video, state.reelPlaybackRate);
      if (suppressClick) {
        suppressReelClickUntil = performance.now() + 420;
        suppressReelClickCard = session.card;
      }
    }
  };
  const speedMenuOptionsHtml = (activeRate, attrName) => REEL_SPEED_OPTIONS.map(s => {
    const lbl = formatReelSpeed(s), sel = activeRate === s;
    return `<button type="button" role="menuitemradio" aria-checked="${sel}" ${attrName}="${s}" class="${sel?'selected':''}"><span>${esc(lbl)}</span>${sel?'<span class="reel-speed-check" aria-hidden="true">✓</span>':''}</button>`;
  }).join('');
  const normalVideoElements = () => ['#viewer-body video', '.rewind-player-frame video', '#story-media-container video'].map(sel => $(sel)).filter(Boolean);
  const syncVideoSpeedControls = (rate = state.videoPlaybackRate) => {
    const label = formatReelSpeed(rate);
    document.querySelectorAll('.video-speed-picker').forEach(picker => {
      const btn = picker.querySelector('[data-video-speed-toggle]');
      if (btn) {
        btn.textContent = label;
        btn.classList.toggle('active', rate !== 1);
        btn.setAttribute('aria-label', `Playback speed (${label})`);
      }
      const menu = picker.querySelector('.video-speed-menu');
      if (menu) menu.innerHTML = speedMenuOptionsHtml(rate, 'data-video-speed');
    });
  };
  const closeVideoSpeedMenus = (exceptPicker = null) => {
    document.querySelectorAll('.video-speed-picker.is-open').forEach(picker => {
      if (exceptPicker && picker === exceptPicker) return;
      picker.classList.remove('is-open');
      picker.querySelector('.video-speed-menu')?.classList.add('hidden');
      picker.querySelector('[data-video-speed-toggle]')?.setAttribute('aria-expanded', 'false');
    });
  };
  const setVideoPlaybackRate = rate => {
    const next = REEL_SPEED_OPTIONS.includes(Number(rate)) ? Number(rate) : 1;
    state.videoPlaybackRate = next;
    try { localStorage.setItem('pb_video_speed', String(next)); } catch {}
    normalVideoElements().forEach(video => applyReelPlaybackRate(video, next));
    syncVideoSpeedControls(next);
  };
  const bindNormalVideoSpeed = video => {
    if (!video) return;
    applyReelPlaybackRate(video, state.videoPlaybackRate);
    if (video.dataset.speedBound === '1') return;
    video.dataset.speedBound = '1';
    for (const ev of ['loadedmetadata', 'play', 'playing']) {
      video.addEventListener(ev, () => applyReelPlaybackRate(video, state.videoPlaybackRate));
    }
  };
  const syncReelMuteControl=(card,muted)=>{const button=card?.querySelector('[data-reel-control=mute]');if(button){button.innerHTML=reelControlIcon('mute',false,muted);button.setAttribute('aria-label',muted?'Unmute reel':'Mute reel')}};
  const reelActionIcon = (kind,active=false) => {const paths={like:active?'<path d="M12 21s-8-4.9-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 6.1-8 11-8 11z"/>':'<path d="M20.8 10.3c0 5.5-8.8 10.7-8.8 10.7S3.2 15.8 3.2 10.3A4.3 4.3 0 0 1 12 8a4.3 4.3 0 0 1 8.8 2.3z"/>',save:active?'<path d="M6 3h12v18l-6-4-6 4z" fill="currentColor"/>':'<path d="M6 3h12v18l-6-4-6 4z"/>',comments:'<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6.5A7.5 7.5 0 1 1 20 11.5z"/>',repost:'<path d="M17 3l4 4-4 4M3 7h18M7 21l-4-4 4-4m14 4H3"/>',history:'<path d="M3 12a9 9 0 1 0 2.64-6.36L3 8m0-5v5h5m4-1v5l3 2"/>',remove:'<path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"/>'};return `<svg class="reel-action-svg reel-action-${kind}${active?' is-active':''}" viewBox="0 0 24 24" aria-hidden="true" fill="${kind==='like'&&active?'currentColor':'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[kind]}</svg>`};
  const api = async (path, options={}) => { const headers=new Headers(options.headers||{}); if(state.key)headers.set('Authorization',`Bearer ${state.key}`); const isBlob=typeof Blob!=='undefined'&&options.body instanceof Blob; if(options.body && !(options.body instanceof FormData) && !isBlob && typeof options.body!=='string'){headers.set('Content-Type','application/json');options.body=JSON.stringify(options.body)} const res=await fetch(path,{...options,headers}); if(!res.ok){let msg=`Request failed (${res.status})`;try{const j=await res.json();msg=j.detail||j.message||msg}catch{};throw Object.assign(new Error(msg),{status:res.status})} return (res.headers.get('content-type')||'').includes('application/json')?res.json():res; };
  const qs = obj => {const p=new URLSearchParams();Object.entries(obj||{}).forEach(([k,v])=>{if(v!==undefined&&v!==null&&v!=='')p.set(k,v)});return p.toString()};
  const dqs = extra => qs({device_id:state.device,...extra});
  const device = () => state.devices.find(d=>d.device_id===state.device)||{};
  let toastTimer = null;
  const showToast = msg => {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.classList.remove('show');
      toastTimer = null;
    }, 2800);
  };
  const fail = e => { if(e.status===401 && !e.keepSession){if(state.webAccountDevice){localStorage.removeItem('pb_web_session_token');localStorage.removeItem('pb_web_session_device_id');localStorage.setItem('pb_web_signed_out','1')}else localStorage.removeItem('pb_api_key');state.key='';state.webAccountDevice='';$('#shell').classList.remove('qr-linked-account');$('#shell').classList.add('hidden');$('#login').classList.remove('hidden');$('#login-error').textContent='Your session expired. Sign in again to continue.'} else showToast(e.message||'Something went wrong'); };
  const mediaUrl = async (path, params={}) => {const url=`${path}?${qs(params)}`; if(state.mediaUrls.has(url))return state.mediaUrls.get(url);const blob=await api(url);const object=URL.createObjectURL(await blob.blob());state.mediaUrls.set(url,object);return object};
  const thumbPath = (it, shared=false) => {const p=it.relative_path||it.path||it.file_path||'';if(it.share_id)return `/api/share/${it.share_id}/thumbnail?${qs({device_id:state.device,token:state.key})}`;const isShared=shared||(it.source_type&&it.source_type!=='phone'),sourceId=it.source_id||state.source;if(isShared)return `/api/shared/${encodeURIComponent(sourceId)}/thumbnail?${qs({device_id:state.device,path:p,relative_path:p,token:state.key})}`;return `/api/files/thumbnail?${qs({device_id:it.source_id||state.device,path:p,relative_path:p,token:state.key})}`};
  const previewUrl = it => {const auth={device_id:state.device,token:state.key};if(it.share_id)return `/api/share/${encodeURIComponent(it.share_id)}/preview?${qs(auth)}`;const p=it.relative_path||it.path||it.file_path||'',shared=!!it.shared||!!(it.source_type&&it.source_type!=='phone');if(shared){const sourceId=it.source_id||state.source;return `/api/shared/${encodeURIComponent(sourceId)}/preview?${qs({...auth,relative_path:p})}`}return `/api/files/preview?${qs({...auth,path:p})}`};
  const itemName = it => it.name||it.filename||(it.relative_path||it.path||'').split(/[\\/]/).pop()||'Untitled';
  const isVideo = it => /\.(mp4|mov|m4v|webm|avi|mkv|3gp|wmv)$/i.test(itemName(it)) || String(it.mime_type||it.content_type||'').startsWith('video/');
  const isImage = it => /\.(jpe?g|png|webp|gif|heic|heif|bmp|tiff?|avif|dng|cr2|nef|arw|orf|rw2)$/i.test(itemName(it)) || String(it.mime_type||it.content_type||'').startsWith('image/');
  const fileTypePreview = it => {
    const name=itemName(it),extension=(name.match(/\.([^.\\/]+)$/)?.[1]||'FILE').toUpperCase(),audio=/\.(mp3|wav|m4a|aac|flac|ogg|opus|wma|aiff?|mid|midi)$/i.test(name),archive=/\.(zip|rar|7z|tar|gz|bz2|xz)$/i.test(name),document=/\.(pdf|docx?|xlsx?|pptx?|txt|csv|rtf|md|json|xml)$/i.test(name),kind=audio?'audio':archive?'archive':document?'document':'file';
    const mark=audio?'<path d="M14 4v11.5a3 3 0 1 1-2-2.83V7l8-2v8.5a3 3 0 1 1-2-2.83V3z"/>':archive?'<path d="M8 3h8l2 3v15H6V6l2-3zM8 8h8M8 12h8M8 16h8"/><path d="M11 8v2m2-2v2m-2 2v2m2-2v2m-2 2v2m2-2v2"/>':document?'<path d="M8 10h8M8 14h8M8 18h5"/>':'<path d="M8 11h8M8 15h8"/>';
    return `<div class="file-type-preview file-type-${kind}" role="img" aria-label="${esc(extension)} ${audio?'audio':archive?'archive':document?'document':'file'}"><svg viewBox="0 0 40 48" aria-hidden="true"><path class="file-type-sheet" d="M7 2h17l9 9v34H7z"/><path class="file-type-fold" d="M24 2v10h9"/>${mark}</svg><span>${esc(extension.length>6?extension.slice(0,6):extension)}</span></div>`;
  };
  const when = v => {
    if (!v) return '';
    const numeric = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : NaN);
    // API dates are normally epoch seconds, but sync sessions deliberately use
    // epoch milliseconds.  Handle both before asking Date to parse a string.
    const magnitude = Math.abs(numeric);
    const milliseconds = magnitude >= 1e17 ? numeric / 1e6 : magnitude >= 1e14 ? numeric / 1e3 : magnitude >= 1e11 ? numeric : numeric * 1000;
    const d = Number.isFinite(numeric) ? new Date(milliseconds) : new Date(v);
    return Number.isNaN(+d) ? String(v) : d.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});
  };
  const placeLabel = p => p?.name||p?.place_name||p?.place||p?.label||(Number.isFinite(Number(p?.lat))&&Number.isFinite(Number(p?.lon))?`${Number(p.lat).toFixed(2)}°, ${Number(p.lon).toFixed(2)}°`:'Unnamed place');
  const placeCardMarkup = p => `<button class="trip-card place-card animate-fade-in" data-place="${esc(p.cluster_key||p.id||'')}">${p.cover?`<img loading="lazy" src="${esc(thumbPath(p.cover))}" alt="${esc(placeLabel(p))}" onerror="this.classList.add('cover-unavailable')">`:`<div class="place-cover-placeholder" aria-hidden="true">⌖</div>`}<div class="place-copy"><h3 data-place-title="${esc(p.cluster_key||p.id||'')}">${esc(placeLabel(p))}</h3><small class="muted">${Number(p.count||p.media_count||0).toLocaleString()} memories</small></div></button>`;
  const tripCardMarkup = t => `<button class="trip-card trip-cover-card animate-fade-in" data-trip="${esc(t.id||t.trip_id)}">${t.cover?`<img loading="lazy" src="${esc(thumbPath(t.cover))}" alt="${esc(t.title||'Trip')}" onerror="this.style.display='none'">`:`<div class="trip-cover-placeholder">⌖</div>`}<div class="trip-cover-copy"><span class="badge">${esc(t.media_count||t.item_count||'')} PHOTOS</span><h3>${esc(t.title||t.name||t.location||'Trip')}</h3><small class="muted">${esc(when(t.start_time||t.start_date))}${t.end_time||t.end_date?` — ${esc(when(t.end_time||t.end_date))}`:''}</small></div></button>`;
  async function resolvePlaceNames(places,run,isCurrent,onUpdate){for(const place of places||[]){if(!place.name_pending||!place.cluster_key)continue;if(run!==state.placeNameRun||!isCurrent())return;try{const result=await api(`/api/memories/places/${encodeURIComponent(place.cluster_key)}/name?${dqs({})}`);if(run!==state.placeNameRun||!isCurrent())return;place.name=result.name;place.name_pending=!!result.name_pending;onUpdate?.(place)}catch{}}}
  const galleryItem = it => ({path:it.relative_path||it.path||it.file_path||'',share_id:it.share_id||'',shared:!!it.shared||!!(it.source_type&&it.source_type!=='phone'),source_id:it.source_id||'',source_type:it.source_type||'',name:itemName(it),video:isVideo(it)||!!it.is_video});
  const galleryCards = (items,opts={}) => {const id=`gallery-${++state.gallerySeq}`;state.galleries.set(id,(items||[]).map(galleryItem));return `<div class="grid ${opts.gridClass||''}">${(items||[]).map((it,i)=>imgCard(it,{...opts,galleryId:id,galleryIndex:i})).join('')}</div>`};
  const itemParentDir = it => {const p=(it?.relative_path||it?.path||'').replace(/\\/g,'/');const idx=p.lastIndexOf('/');return idx>0?p.slice(0,idx):''};
  const imgCard = (it, opts={}) => {const shared=!!opts.shared||!!(it.source_type&&it.source_type!=='phone'),missing=!shared&&!!it.missing_on_disk,descriptor=galleryItem({...it,shared}),image=!missing&&(isImage(it)||isVideo(it)||it.is_video),folderLabel=missing?itemParentDir(it):'',metaDetails=missing?[folderLabel,itemSizeLabel(it),'Not on disk'].filter(Boolean).join(' · '):itemDetails(it);return `<article class="media-card ${missing?'is-missing-disk':''}" data-open-item="${esc(JSON.stringify(descriptor))}" ${opts.galleryId?`data-gallery-id="${esc(opts.galleryId)}" data-gallery-index="${Number(opts.galleryIndex||0)}"`:''}>${image?`<img loading="lazy" src="${esc(thumbPath(it,shared))}" alt="${esc(itemName(it))}" onerror="this.style.opacity='.15'">`:fileTypePreview(it)}${missing?'<span class="missing-disk-badge">Not on disk</span>':''}<div class="media-overlay"><strong title="${esc(it.relative_path||it.path||itemName(it))}">${esc(itemName(it))}</strong>${metaDetails?`<span>${esc(metaDetails)}</span>`:''}</div>${!missing&&(isVideo(it)||it.is_video)?'<span class="play" aria-hidden="true">▶</span>':''}${opts.select?`<input class="select-file" type="checkbox" data-select-path="${esc(it.relative_path||it.path||'')}" data-source-type="${shared?'shared':'phone'}" data-source-key="${esc(shared?(it.source_id||state.source):state.device)}" data-size="${Number(it.size||0)}" data-modified="${Number(it.modified_time||0)}" aria-label="Select ${esc(itemName(it))}" title="Select ${esc(itemName(it))}">`:''}</article>`};
  const memoryFeatureMedia = it => {
    if(isVideo(it)||it.is_video||!isImage(it))return imgCard(it);
    const shared=!!it.shared||!!(it.source_type&&it.source_type!=='phone'),descriptor=galleryItem({...it,shared}),src=previewUrl(it),poster=thumbPath(it,shared),details=itemDetails(it);
    const media=`<img class="memory-full-media memory-full-image" loading="eager" src="${esc(src)}" alt="${esc(itemName(it))}" onerror="if(!this.dataset.fallback){this.dataset.fallback='1';this.src='${esc(poster)}';this.classList.add('thumbnail-fallback')}else{this.closest('.media-card')?.classList.add('media-unavailable')}">`;
    return `<article class="media-card memory-full-card" data-open-item="${esc(JSON.stringify(descriptor))}">${media}<div class="media-overlay"><strong title="${esc(itemName(it))}">${esc(itemName(it))}</strong>${details?`<span>${esc(details)}</span>`:''}</div></article>`;
  };
  const heading = (title,sub,actions='') => `<div class="page-heading"><div><p class="eyebrow">PHONE BACKUP · ${esc(title.toUpperCase())}</p><h1>${esc(title)}</h1><p>${esc(sub||'')}</p></div>${actions}</div>`;
  const pauseAllVideos = () => document.querySelectorAll('video').forEach(v=>v.pause());
  const stopReelPlayback = () => {endReel2xHold(false);closeReelSpeedMenu();if(state.activeVideo){const card=state.activeVideo.closest('.reel-card'),reel=state.reels[Number(card?.dataset.reelCard)];if(reel)trackReelWatch(state.activeVideo,reel,true)}if(state.reelObserver){state.reelObserver.disconnect();state.reelObserver=null}pauseAllVideos();state.activeVideo=null};
  const setPage = page => {if(page==='saved'){page='reels';state.reelShelf='saved';state.reelSaved=true}else if(page==='reels'&&state.page!=='reels'){state.reelShelf='feed';state.reelSaved=false}if(state.webAccountDevice&&(page==='backup'||page==='freeup')){showToast('This action is only available when connected with the server API key');page='feed'}if(page==='library'&&state.page!=='library'){state.source='';state.prefix='';state.librarySearchQuery='';state.libraryMissingOnly=false;state.libraryTreeOpen=true;state.selecting=false;state.selectedFiles=[];state.selectedFolders.clear();state.excludedFolders.clear();state.lastSelectedIndex=-1;state.customReels=null;state.libraryCategory='all'}if(page!=='reels')$('#reel-library-viewer')?.close();if(state.rewindPollTimer){clearInterval(state.rewindPollTimer);state.rewindPollTimer=null}stopReelPlayback();state.page=page;history.replaceState(null,'',`#${page}`);$$('#nav a, #mobile-bottom-nav a').forEach(a=>{const active=a.dataset.page===page;a.classList.toggle('active',active);if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});const pageTitle=$('#page-title');if(pageTitle)pageTitle.textContent=titles[page]||page;$('.sidebar').classList.remove('open');$('#mobile-nav-toggle')?.setAttribute('aria-expanded','false');$('#mobile-nav-toggle')?.setAttribute('aria-label','Open navigation');renderPage().catch(fail)};
  const syncDeviceTitle = () => {
    const cur = device();
    const name = cur.display_name||cur.username||cur.device_name||cur.device_id||'Connected device';
    const el = $('#device-selected-title');
    if (el) el.textContent = name;
  };
  const loadDevices = async () => {const authDevice=state.webAccountDevice||state.device;const r=await api(`/api/devices?${qs({device_id:authDevice||undefined})}`);state.devices=(r.devices||[]).filter(d=>!d.status||['accepted','approved','active'].includes(String(d.status).toLowerCase())); if(!state.devices.length&&!state.webAccountDevice)state.devices=r.devices||[];if(state.webAccountDevice)state.devices=state.devices.filter(d=>d.device_id===state.webAccountDevice);state.devices.sort((a,b)=>(a.device_id==='desktop-server')-(b.device_id==='desktop-server'));const select=$('#device-select');select.innerHTML=state.devices.map(d=>`<option value="${esc(d.device_id)}">${esc(d.display_name||d.username||d.device_name||d.device_id)}</option>`).join(''); if(!state.device||!state.devices.some(d=>d.device_id===state.device))state.device=state.devices[0]?.device_id||'';if(state.device&&!state.webAccountDevice)localStorage.setItem('pb_selected_device',state.device);select.value=state.device;syncDeviceTitle();$('#device-info').textContent=state.devices.length?`${state.devices.length} connected device${state.devices.length===1?'':'s'}`:'No paired devices yet';$('#device-linked-name').textContent=state.webAccountDevice?(device().display_name||device().username||device().device_name||device().device_id||'Your device'):'';if($('#avatar'))$('#avatar').textContent=(device().username||device().device_name||'Y').slice(0,1).toUpperCase()};
  function updateWsPill(status) {
    const pill = $('#ws-status-pill');
    if (!pill) return;
    pill.classList.toggle('is-live', status === 'live');
    pill.classList.toggle('is-offline', status === 'offline');
    const txt = pill.querySelector('.ws-text');
    if (txt) txt.textContent = status === 'live' ? 'Live sync' : status === 'offline' ? 'Reconnecting…' : 'Connecting…';
  }
  let ws = null, wsPingTimer = null, wsReconnectTimer = null;
  function initWebSocket() {
    if (ws) { try { ws.close(); } catch {} ws = null; }
    if (wsPingTimer) clearInterval(wsPingTimer);
    if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
    if (!state.key || !state.device) return;
    updateWsPill('connecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/ws/${encodeURIComponent(state.device)}?token=${encodeURIComponent(state.key)}`;
    try {
      ws = new WebSocket(wsUrl);
      ws.onopen = () => {
        updateWsPill('live');
        wsPingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ action: 'ping' }));
        }, 25000);
      };
      ws.onmessage = e => {
        try {
          const msg = JSON.parse(e.data);
          const t = msg.event || msg.type || '';
          const data = (msg.data && typeof msg.data === 'object') ? msg.data : msg;
          if (t === 'file_uploaded' || t === 'session_complete') {
            const count = Number(data.batched_count || 1);
            const who = data.device_name || (device().device_id === data.device_id ? (device().display_name || device().device_name) : '') || 'device';
            showToast(count > 1 ? `${count} new items backed up from ${who}` : `New media backed up from ${who}`);
            if (state.page === 'activity') activityPage().catch(() => {});
          } else if (t === 'new_share' || t === 'new_post' || t === 'share_created' || t === 'notification') {
            if (!data.shared_by_device_id || data.shared_by_device_id !== state.device) {
              showToast(`New share: ${data.caption || 'A photo album'}`);
            }
            updateUnreadNotifBadge();
            if (state.page === 'feed') feedPage().catch(() => {});
          } else if (t === 'new_reaction' || t === 'reaction_added') {
            if (state.page === 'feed' && data.media_id) {
              const post = $(`[data-post-id="${CSS.escape(String(data.media_id))}"]`);
              if (post && data.counts) {
                const pillsWrap = post.querySelector('.post-rx-pills');
                if (pillsWrap) {
                  const activePills = [...pillsWrap.querySelectorAll('.post-reaction-pill.active')].map(p => p.dataset.emoji);
                  pillsWrap.innerHTML = Object.entries(data.counts)
                    .filter(([_, c]) => Number(c) > 0)
                    .map(([em, c]) => `
                      <span class="post-reaction-pill ${activePills.includes(em) ? 'active' : ''}" data-reaction="${esc(data.media_id)}" data-emoji="${esc(em)}" title="${activePills.includes(em) ? 'Remove reaction' : 'React with ' + em}">
                        ${em} ${c}
                      </span>
                    `).join('');
                }
              }
            }
          } else if (t === 'new_comment' || t === 'comment_added') {
            if (state.page === 'feed' && data.media_id && data.total_comments !== undefined) {
              const post = $(`[data-post-id="${CSS.escape(String(data.media_id))}"]`);
              const btn = post?.querySelector('.post-stats [data-comment]');
              if (btn) btn.textContent = `${Number(data.total_comments)} comments`;
            }
          } else if (t.startsWith('rewind_ready:')) {
            showToast('Your Rewind video is ready!');
            if (state.page === 'memories' && state.memoryMode === 'rewind') {
              void loadRewindStatus();
            }
          }
        } catch {}
      };
      ws.onclose = () => {
        updateWsPill('offline');
        if (wsPingTimer) clearInterval(wsPingTimer);
        wsReconnectTimer = setTimeout(initWebSocket, 4000);
      };
      ws.onerror = () => { try { ws.close(); } catch {} };
    } catch {}
  }
  async function updateUnreadNotifBadge() {
    try {
      const res = await api(`/api/notifications/pending?${dqs({})}`);
      const count = (res.posts || []).length;
      const b = $('#nav-notif-badge');
      if (b) { b.textContent = count; b.classList.toggle('hidden', count === 0); }
    } catch {}
  }

  const refresh = async () => {await loadDevices(); await renderPage()};
  let webPairRequest=null, webPairStopped=false, webPairTimer=null;
  const stopWebPairing=()=>{webPairStopped=true;if(webPairTimer)clearTimeout(webPairTimer);webPairTimer=null;webPairRequest=null};
  function setLoginMode(mode){$('#login-methods').classList.toggle('hidden',mode!=='choice');$('#login-form').classList.toggle('hidden',mode!=='api');$('#web-pair-panel').classList.toggle('hidden',mode!=='android');if(mode==='api')$('#key').focus()}
  async function pollWebPairing(){if(webPairStopped||!webPairRequest)return;try{const result=await api(`/api/web-login/requests/${encodeURIComponent(webPairRequest.request_id)}/poll`,{method:'POST',body:{poll_secret:webPairRequest.poll_secret}});if(webPairStopped||!webPairRequest)return;if(result.status==='approved'){stopWebPairing();state.key=result.token;state.webAccountDevice=result.device_id;state.device=result.device_id;localStorage.setItem('pb_web_session_token',result.token);localStorage.setItem('pb_web_session_device_id',result.device_id);localStorage.removeItem('pb_web_signed_out');$('#web-pair-status').textContent=`Approved for ${result.device_name||'your device'}. Opening your library…`;await init();return}if(result.status==='expired'){stopWebPairing();$('#web-pair-status').textContent='This code expired. Close this panel and request a new one.';return}$('#web-pair-status').textContent='Waiting for approval in the Android app…'}catch(err){$('#web-pair-status').textContent=err.message||'Connection interrupted. Retrying…'}if(!webPairStopped)webPairTimer=setTimeout(pollWebPairing,1500)}
  async function startWebPairing(){stopWebPairing();webPairStopped=false;const button=$('#web-pair-start'),qr=$('#web-pair-qr');button.disabled=true;setLoginMode('android');$('#web-pair-status').textContent='Preparing a secure login request…';qr.innerHTML='<span>Loading QR…</span>';try{const result=await api('/api/web-login/requests',{method:'POST'});webPairRequest={request_id:result.request_id,poll_secret:result.poll_secret};$('#web-pair-code').textContent=result.code;qr.innerHTML=String(result.qr_svg||'').startsWith('<svg')?result.qr_svg:'QR code unavailable';$('#web-pair-status').textContent='Open Phone Backup on Android, choose “Link a browser,” then scan or enter this code.';pollWebPairing()}catch(err){$('#web-pair-status').textContent=err.message||'Could not create a login request.'}finally{button.disabled=false}}
  $('#login-api-start').addEventListener('click',()=>setLoginMode('api'));
  $('#login-methods-back').addEventListener('click',()=>setLoginMode('choice'));
  $('#web-pair-start').addEventListener('click',startWebPairing);
  $('#web-pair-close').addEventListener('click',()=>{stopWebPairing();setLoginMode('choice')});
  const init = async () => {if(!state.key){$('#login').classList.remove('hidden');setLoginMode('choice');return} try{await api('/ping');await loadDevices();$('#login').classList.add('hidden');$('#shell').classList.toggle('qr-linked-account',!!state.webAccountDevice);$('#shell').classList.remove('hidden');setPage(location.hash.slice(1)||'feed'); initWebSocket(); updateUnreadNotifBadge(); if(!state.webAccountDevice)initGlobalDropzone(); }catch(e){if(e.status===401){if(state.webAccountDevice){localStorage.removeItem('pb_web_session_token');localStorage.removeItem('pb_web_session_device_id');localStorage.setItem('pb_web_signed_out','1');state.webAccountDevice='';state.key=''}else localStorage.removeItem('pb_api_key');$('#shell').classList.remove('qr-linked-account');$('#shell').classList.add('hidden');$('#login').classList.remove('hidden');setLoginMode('api');$('#login-error').textContent='Your session expired. Sign in again to continue.'}else{ $('#login').classList.remove('hidden');$('#login-error').textContent=e.message}}};
  async function renderPage(){stopReelPlayback();content.classList.toggle('reels-mode',state.page==='reels');state.galleries.clear();if(!state.device&&state.page!=='settings'){content.removeAttribute('aria-busy');content.innerHTML=`${heading('Pair a device','Pair your phone in the Android app to see its backups.')}<div class="empty">No devices are paired with this server.</div>`;return} content.setAttribute('aria-busy','true');content.innerHTML='<div class="app-page-skeleton" role="status" aria-label="Loading page"><span class="sr-only">Loading page…</span><div class="skeleton-heading"></div><div class="skeleton-toolbar"><i></i><i></i><i></i></div><div class="skeleton-media-grid"><i></i><i></i><i></i><i></i><i></i><i></i></div></div>'; const fn={home:homePage,feed:feedPage,reels:()=>reelsPage(state.reelShelf),library:libraryPage,backup:backupPage,memories:memoriesPage,trips:tripsPage,notifications:notificationsPage,freeup:freeupPage,activity:activityPage,settings:settingsPage}[state.page]||feedPage; try{await fn();content.removeAttribute('aria-busy')}catch(err){content.removeAttribute('aria-busy');content.innerHTML=`${heading('This page could not load','Check the server connection, then try again.')}<div class="page-error panel" role="alert"><div class="page-error-mark" aria-hidden="true">!</div><div><h2>We couldn’t load ${esc(titles[state.page]||'this page')}</h2><p>${esc(err?.message||'The request failed. Your backed up files are unchanged.')}</p><button class="button primary" type="button" data-action="reload">Try again</button></div></div>`;throw err;} }
  async function homePage(){const d=device();const [today,feed]=await Promise.allSettled([api(`/api/memories/today?${dqs({local_date:new Date().toLocaleDateString('en-CA'),tz_offset_minutes:new Date().getTimezoneOffset()})}`),api(`/api/feed?${dqs({offset:0,limit:4})}`)]);const t=today.status==='fulfilled'?today.value:{};const posts=feed.status==='fulfilled'?(feed.value.items||[]):[];const total=Number(d.total_files??d.files_backed_up??0),bytes=Number(d.total_size??d.total_bytes??0); const memItems=extractItems(t).slice(0,4);content.innerHTML=`<div class="hero"><div><p class="eyebrow">YOUR PHOTOS, SAFE AND CLOSE</p><h1>A little more room for the moments that matter.</h1><p>Your phone's memories are backed up and ready whenever you need them.</p><button class="button primary" data-go="library">Open your library <span>↗</span></button></div><div class="hero-art">✳</div></div><div class="stats"><div class="stat"><span>Backed up files</span><b>${total.toLocaleString()}</b></div><div class="stat"><span>Library size</span><b>${nice(bytes)}</b></div><div class="stat"><span>Device</span><b style="font-size:15px">${esc(d.display_name||d.device_name||'Phone')}</b></div><div class="stat"><span>Server</span><b style="font-size:15px;color:var(--lime)">Connected</b></div></div><div class="section-head"><h3>On this day</h3><button class="link-button" data-go="memories">Explore memories →</button></div>${memItems.length?`<div class="grid">${memItems.map(x=>imgCard(x)).join('')}</div>`:`<div class="panel"><h3>Memories will show up here</h3><p>Once your media has been indexed, this space brings back moments from this day in years past.</p><button class="button subtle" data-action="reindex">Refresh memory index</button></div>`}<div class="section-head"><h3>From your feed</h3><button class="link-button" data-go="feed">See all →</button></div>${posts.length?renderPosts(posts.slice(0,2)):'<div class="empty">Your shared posts will appear here.</div>'}`}
  function extractItems(x,seen=new WeakSet(),depth=0){if(!x||depth>=32)return[];if(typeof x==='object'){if(seen.has(x))return[];seen.add(x)}if(Array.isArray(x))return x.flatMap(item=>extractItems(item,seen,depth+1));if(x.path||x.relative_path||x.share_id)return[x];return ['items','files','media','photos','results','groups','days','cover'].flatMap(k=>x[k]?extractItems(x[k],seen,depth+1):[])}
  async function feedPage(){state.feedGeneration++;state.feedOffset=0;state.feedLoading=false;state.feedHasMore=true;const r=await api(`/api/feed?${dqs({offset:0,limit:12})}`);const items=r.items||[];state.feedItems=items;state.feedOffset=items.length;state.feedHasMore=!!r.has_more;state.feedTotal=Number(r.total||items.length);renderFeedContent(state.feedTotal);}
  function feedPostSearchText(post){const items=post.items||post.media||[];return [post.shared_by,post.display_name,post.shared_by_name,post.username,post.shared_by_device_id,post.caption,post.group_caption,post.post_title,...items.flatMap(item=>[item.path,item.relative_path,item.name,item.filename])].filter(Boolean).join(' ').toLocaleLowerCase()}
  function feedPostSortValue(post,field){const items=post.items||post.media||[];const first=items[0]||post;if(field==='name')return String(itemName(first)||post.caption||post.post_title||'').toLocaleLowerCase();if(field==='type'){const path=first.path||first.relative_path||itemName(first)||'';return String(path).split('.').pop().toLocaleLowerCase()}if(field==='size')return items.reduce((total,item)=>total+Number(item.size||0),Number(post.size||0));const value=post.created_at||post.shared_at||post.timestamp||0;const numeric=Number(value);return Number.isFinite(numeric)&&numeric>0?numeric*(numeric<1e12?1000:1):(Date.parse(value)||0)}
  function visibleFeedItems(items=state.feedItems){let results=items;if(state.feedDeviceFilter)results=results.filter(post=>String(post.shared_by_device_id||'')===String(state.feedDeviceFilter.id));const query=state.feedSearchQuery.trim().toLocaleLowerCase();if(query)results=results.filter(post=>feedPostSearchText(post).includes(query));const field=state.feedSortField,dir=state.feedSortDir;return [...results].sort((a,b)=>{const av=feedPostSortValue(a,field),bv=feedPostSortValue(b,field);const cmp=typeof av==='number'&&typeof bv==='number'?av-bv:String(av).localeCompare(String(bv),undefined,{numeric:true,sensitivity:'base'});return (dir==='asc'?cmp:-cmp)||String(a.group_id||a.groupId||a.media_id||'').localeCompare(String(b.group_id||b.groupId||b.media_id||''))})}
  function feedSearchMarkup(){const options=[['name','Name'],['date','Date'],['type','Type'],['size','Size']];return `<div class="feed-search-filter"><div class="feed-search-row"><div class="feed-search-box" role="search"><span aria-hidden="true">⌕</span><input id="feed-search" type="search" aria-label="Search feed" value="${esc(state.feedSearchQuery)}" placeholder="Search device, file, folder, caption…" autocomplete="off"><button id="feed-search-clear" class="feed-search-clear ${state.feedSearchQuery?'':'hidden'}" type="button" aria-label="Clear feed search">×</button></div><button class="feed-sort-button ${state.feedSortMenuOpen?'active':''}" type="button" data-feed-sort-toggle aria-label="Sort feed" aria-expanded="${state.feedSortMenuOpen}">↕</button></div><div class="feed-match-count ${state.feedSearchQuery.trim()?'':'hidden'}" id="feed-match-count">${visibleFeedItems().length.toLocaleString()} of ${state.feedTotal.toLocaleString()} posts</div><div class="feed-sort-menu ${state.feedSortMenuOpen?'':'hidden'}" id="feed-sort-menu" role="group" aria-label="Sort feed">${options.map(([field,label])=>`<button type="button" data-feed-sort-field="${field}" class="${state.feedSortField===field?'selected':''}">${label}<span>${state.feedSortField===field?(state.feedSortDir==='asc'?'↑':'↓'):''}</span></button>`).join('')}</div></div>`}
  function renderFeedContent(total=state.feedTotal||state.feedItems.length){state.feedTotal=Number(total||state.feedItems.length);content.innerHTML=`<div class="feed-page-layout">${heading('Your feed','Moments shared with you and posts from your connected devices.','<button class="button" data-action="reload">↻ Refresh</button>')}${feedSearchMarkup()}${state.feedDeviceFilter?`<div class="feed-filter-bar"><span>Showing posts from <b>${esc(state.feedDeviceFilter.name)}</b></span><button class="button subtle" data-feed-device-clear>Show all posts</button></div>`:''}<div class="toolbar"><span class="badge">${state.feedTotal.toLocaleString()} POSTS</span><button class="button primary" data-action="create-direct-post">＋ Create post</button><button class="button subtle" data-action="share-from-library">Share from library</button></div><div id="feed-results"></div></div>`;renderFeedResults()}
  function renderFeedResults(){const host=$('#feed-results');if(!host)return;state.feedObserver?.disconnect();const items=visibleFeedItems(),query=state.feedSearchQuery.trim();if(items.length){host.innerHTML=`${renderPosts(items)}<div id="feed-sentinel" class="feed-sentinel">${state.feedHasMore?(query?'Searching more posts…':'Loading more posts…'):'You’re all caught up'}</div>`}else if(state.feedHasMore){host.innerHTML=`<div class="empty">${query?'Searching more posts…':state.feedDeviceFilter?`Loading posts shared by ${esc(state.feedDeviceFilter.name)}…`:'Loading your feed…'}</div><div id="feed-sentinel" class="feed-sentinel">Loading more posts…</div>`}else{host.innerHTML=`<div class="empty">${query?`No posts match “${esc(query)}”.`:state.feedDeviceFilter?`${esc(state.feedDeviceFilter.name)} has no posts in this feed.`:'Nothing in your feed yet. Share photos with a paired device to get started.'}</div>`}if(items.length||state.feedHasMore)observeFeed();const count=$('#feed-match-count');if(count){count.textContent=`${items.length.toLocaleString()} of ${state.feedTotal.toLocaleString()} posts`;count.classList.toggle('hidden',!query)}const clear=$('#feed-search-clear');if(clear)clear.classList.toggle('hidden',!state.feedSearchQuery)}
  async function loadMoreFeed(){if(state.feedLoading||!state.feedHasMore)return;state.feedLoading=true;const generation=state.feedGeneration;try{const r=await api(`/api/feed?${dqs({offset:state.feedOffset,limit:12})}`);if(state.page!=='feed'||generation!==state.feedGeneration)return;const items=r.items||[];state.feedItems.push(...items);state.feedOffset+=items.length;state.feedHasMore=!!r.has_more;state.feedTotal=Number(r.total||state.feedTotal);renderFeedResults()}catch(e){const sentinel=$('#feed-sentinel');if(sentinel?.isConnected)sentinel.textContent='Could not load more posts. Scroll to retry.';fail(e)}finally{state.feedLoading=false}}
  function observeFeed(){const sentinel=$('#feed-sentinel');if(!sentinel)return;state.feedObserver?.disconnect();state.feedObserver=new IntersectionObserver(entries=>{if(entries.some(x=>x.isIntersecting))loadMoreFeed()},{root:content,rootMargin:'500px 0px'});state.feedObserver.observe(sentinel)}
  function syncPostReactorsLink(post,mediaId,counts){const total=Object.values(counts||{}).reduce((sum,value)=>sum+Number(value||0),0);let button=post?.querySelector('[data-post-reactors]');if(total>0){if(!button){button=document.createElement('button');button.type='button';button.className='post-reactors-link';post.querySelector('.post-rx-summary')?.append(button)}button.dataset.postReactors=String(mediaId);button.textContent=`${total} ${total===1?'reaction':'reactions'}`;button.setAttribute('aria-label',`View ${total} ${total===1?'reaction':'reactions'}`)}else button?.remove()}
  const feedReactionObserver=new MutationObserver(records=>{for(const record of records){const pills=record.target;if(!(pills instanceof Element)||!pills.matches('.post-rx-pills'))continue;const post=pills.closest('.feed-post');if(!post)continue;const counts={};pills.querySelectorAll('.post-reaction-pill').forEach(pill=>{const count=Number(pill.textContent.match(/(\d+)\s*$/)?.[1]||0);if(count>0)counts[pill.dataset.emoji]=count});syncPostReactorsLink(post,post.dataset.postId,counts)}});
  feedReactionObserver.observe(content,{childList:true,subtree:true});
  function openDriveFolderDialog(){const dialog=$('#drive-folder-dialog'),error=$('#drive-folder-error');if(error)error.textContent='';if(dialog&&!dialog.open)dialog.showModal();$('#drive-folder-link')?.focus()}
  async function submitDriveFolder(event){event.preventDefault();const input=$('#drive-folder-link'),submit=$('#drive-folder-submit'),link=input?.value.trim()||'',error=$('#drive-folder-error');if(!link)return;if(submit){submit.disabled=true;submit.textContent='Adding…'}if(error)error.textContent='';try{const result=await api(`/api/shared/google-drive/add?${dqs({})}`,{method:'POST',body:{link,label:''}}),entry=result.entry;$('#drive-folder-dialog')?.close();showToast(`Added ${entry?.label||'Google Drive folder'}`);state.sharedBrowseCache.clear();state.sharedExpanded.clear();state.librarySearchQuery='';state.libraryCategory='all';state.prefix='';state.source='';state.selectedFiles=[];state.selectedFolders.clear();state.excludedFolders.clear();if(state.page==='reels'&&state.reelSection==='shared'){await reelsPage('feed',Math.max(Date.now(),state.reelSeed+1));return}await libraryPage();if(entry?.id)await showShared(entry.id)}catch(err){if(error)error.textContent=err.message||'Could not add this Google Drive folder.'}finally{if(submit){submit.disabled=false;submit.textContent='Add folder'}}}
  function openFeedPostFiles(serialized,title='Post files') {
    const dialog=$('#feed-post-files-dialog'),host=$('#feed-post-files-grid');
    if(!dialog||!host)return;
    let items=[];try{items=JSON.parse(serialized||'[]')}catch{}
    if(!Array.isArray(items))items=[];
    $('#feed-post-files-title').textContent=title||'Post files';
    $('#feed-post-files-count').textContent=`${items.length} ${items.length===1?'item':'items'}`;
    state.feedPostFiles=items;
    /** @type {HTMLButtonElement} */ ($('[data-feed-post-download]')).disabled=!items.length||!!state.feedPostDownloading;
    const downloadStatus=/** @type {HTMLElement} */ ($('#feed-post-download-status'));
    downloadStatus.hidden=!state.feedPostDownloading;
    if(state.feedPostDownloading)downloadStatus.textContent='A download is already being prepared.';
    state.feedPostVideos=items.filter(item=>isVideo(item)||item.video||item.is_video);
    $('[data-feed-post-open-reels]')?.classList.toggle('hidden',!state.feedPostVideos.length);
    host.innerHTML=items.length?galleryCards(items,{gridClass:'feed-post-file-grid'}):'<div class="empty">No files in this post.</div>';
    if(!dialog.open)dialog.showModal();
  }
  // Store files without compression so already-compressed photos and videos
  // can be packaged without another encoding pass.
  const zipCrcTable=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0});
  /** @param {Blob} blob */
  async function zipCrc32(blob){
    let crc=0xffffffff;
    const reader=blob.stream().getReader();
    try{for(;;){const {value,done}=await reader.read();if(done)break;for(const byte of value)crc=zipCrcTable[(crc^byte)&255]^(crc>>>8)}}finally{reader.releaseLock()}
    return (crc^0xffffffff)>>>0;
  }
  /** @param {{name: string, blob: Blob}[]} files */
  async function makePostZip(files){
    const parts=[],directory=[],names=new Set(),encoder=new TextEncoder();
    let offset=0,dirSize=0;
    /** @param {number} size @returns {[Uint8Array<ArrayBuffer>, DataView]} */
    const header=size=>{const bytes=new Uint8Array(size);return [bytes,new DataView(bytes.buffer)]};
    for(const file of files){
      let name=(String(file.name||'file').split(/[/\\]/).pop()||'file').replace(/[<>:"|?*]/g,'_');
      name=Array.from(name,char=>char.charCodeAt(0)<32?'_':char).join('');
      const original=name, dot=name.lastIndexOf('.');let n=1;
      while(names.has(name)){name=dot>0?`${original.slice(0,dot)}_${n++}${original.slice(dot)}`:`${original}_${n++}`}
      names.add(name);
      const encoded=encoder.encode(name),size=file.blob.size;
      if(encoded.length>65535||size>=0xffffffff||offset+30+encoded.length+size>=0xffffffff)throw new Error('This post is too large for a browser ZIP download. Download files individually.');
      const crc=await zipCrc32(file.blob);
      const [local,lv]=header(30);lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x800,true);lv.setUint16(12,0x21,true);lv.setUint32(14,crc,true);lv.setUint32(18,size,true);lv.setUint32(22,size,true);lv.setUint16(26,encoded.length,true);
      const [central,cv]=header(46);cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x800,true);cv.setUint16(14,0x21,true);cv.setUint32(16,crc,true);cv.setUint32(20,size,true);cv.setUint32(24,size,true);cv.setUint16(28,encoded.length,true);cv.setUint32(42,offset,true);
      parts.push(local,encoded,file.blob);directory.push(central,encoded);offset+=30+encoded.length+size;dirSize+=46+encoded.length;
    }
    if(files.length>65535||offset+dirSize+22>=0xffffffff)throw new Error('This post is too large for a browser ZIP download. Download files individually.');
    const [end,ev]=header(22);ev.setUint32(0,0x06054b50,true);ev.setUint16(8,files.length,true);ev.setUint16(10,files.length,true);ev.setUint32(12,dirSize,true);ev.setUint32(16,offset,true);
    return new Blob([...parts,...directory,end],{type:'application/zip'});
  }
  async function downloadFeedPostFiles(){
    const postFiles=state.feedPostFiles,items=[...(postFiles||[])];
    const button=/** @type {HTMLButtonElement} */ ($('[data-feed-post-download]'));
    const status=/** @type {HTMLElement} */ ($('#feed-post-download-status'));
    if(!items.length||state.feedPostDownloading)return;
    const device=state.device,key=state.key;
    /** @param {string} message */
    const updateStatus=message=>{if(state.feedPostFiles===postFiles)status.textContent=message};
    state.feedPostDownloading=true;button.disabled=true;status.hidden=false;
    try{
      const files=[];let totalBytes=0;
      for(const [index,item] of items.entries()){
        updateStatus(`Preparing download ${index+1} of ${items.length}…`);
        const auth={device_id:device},path=item.path||item.relative_path||item.file_path||'';
        const shared=!!item.shared||(item.source_type&&item.source_type!=='phone');
        const sourceId=item.source_id||item.source_key||(item.shared?state.source:'');
        const url=item.share_id?`/api/share/${encodeURIComponent(item.share_id)}/download?${qs(auth)}`:shared?`/api/shared/${encodeURIComponent(sourceId)}/download?${qs({...auth,relative_path:path})}`:`/api/files/download?${qs({...auth,path})}`;
        const response=await fetch(url,{headers:{Authorization:`Bearer ${key}`}});
        if(!response.ok)throw Object.assign(new Error(`Could not download ${itemName(item)} (${response.status}).`),{status:response.status});
        const blob=await response.blob();totalBytes+=blob.size;
        if(totalBytes>=0xffffffff)throw new Error('This post is too large for a browser ZIP download. Download files individually.');
        files.push({name:itemName(item),blob});
      }
      updateStatus('Creating ZIP…');
      const blob=await makePostZip(files),url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download='post_files.zip';document.body.appendChild(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);updateStatus('Download ready.');showToast('Post ZIP download ready');
    }catch(error){updateStatus(error instanceof Error?error.message:'Could not download post files.');if((error instanceof Error&&'status' in error&&error.status===401)||state.feedPostFiles!==postFiles||!$('#feed-post-files-dialog').open)fail(error)}finally{state.feedPostDownloading=false;button.disabled=!(state.feedPostFiles||[]).length;if(state.feedPostFiles!==postFiles)status.hidden=true}
  }
  $('[data-feed-post-download]')?.addEventListener('click',()=>{void downloadFeedPostFiles()});
  function renderPosts(posts){return `<div class="feed-layout">${posts.map(post=>{const items=post.items||post.media||[];const first=items[0]||post;const mediaId=first.media_id||post.media_id||'';const who=post.display_name||post.shared_by||post.shared_by_name||post.username||'Shared moment';const caption=post.caption||post.post_title||'';const userRx=post.user_reactions||[],myEmoji=userRx[0]||'';const count=Number(post.comment_count||0),reactionCounts=post.reaction_counts||{},reactionTotal=Object.values(reactionCounts).reduce((sum,value)=>sum+Number(value||0),0);const shown=items.length?items:[first];const descriptors=shown.map(it=>({...galleryItem(it),media_id:it.media_id||'',shared_by:who,display_name:who,shared_by_device_id:post.shared_by_device_id||it.shared_by_device_id||'',caption,user_reactions:it.user_reactions||(shown.length===1?userRx:[]),reaction_counts:it.reaction_counts||(shown.length===1?reactionCounts:{}),comment_count:Number(it.comment_count??(shown.length===1?count:0)),repost_count:Number(it.repost_count||0),is_saved:!!it.is_saved,user_has_reposted:!!it.user_has_reposted}));const encoded=esc(JSON.stringify(descriptors));const album=shown.slice(0,4).map((it,i)=>{const thumb=it.share_id?`/api/share/${it.share_id}/thumbnail?${qs({device_id:state.device,token:state.key})}`:thumbPath(it);return `<button class="post-album-item" data-open-album="${encoded}" data-album-index="${i}"><img loading="lazy" src="${esc(thumb)}" alt="${esc(itemName(it))}" onerror="this.style.opacity='.2'">${isVideo(it)||it.is_video?'<span class="album-play">▶</span>':''}${i===3&&shown.length>4?`<span class="album-more">+${shown.length-4}</span>`:''}</button>`}).join('');return `<article class="feed-post" data-post-id="${esc(mediaId)}"><div class="post-head"><div class="avatar">${esc(who.slice(0,1).toUpperCase())}</div><div><b><button class="post-author-filter" type="button" data-feed-device-filter="${esc(post.shared_by_device_id||'')}" data-feed-device-name="${esc(who)}" ${post.shared_by_device_id?'':'disabled'}>${esc(who)}</button></b><small>${esc(when(post.created_at||post.shared_at||post.timestamp))}${shown.length>1?` · ${shown.length} items`:''}</small></div></div>${caption?`<div class="post-caption">${esc(caption)}</div>`:''}<div class="post-album ${shown.length===1?'single':`count-${Math.min(shown.length,4)}`}">${album}</div><div class="post-stats"><div class="post-rx-summary"><span class="post-rx-pills">${Object.entries(reactionCounts).filter(([_,c])=>Number(c)>0).map(([em,c])=>`<span class="post-reaction-pill ${userRx.includes(em)?'active':''}" data-reaction="${esc(mediaId)}" data-emoji="${esc(em)}" title="${userRx.includes(em)?'Remove reaction':'React with '+em}">${em} ${c}</span>`).join('')}</span>${reactionTotal?`<button type="button" class="post-reactors-link" data-post-reactors="${esc(mediaId)}" aria-label="View ${reactionTotal} ${reactionTotal===1?'reaction':'reactions'}">${reactionTotal} ${reactionTotal===1?'reaction':'reactions'}</button>`:''}</div><button class="link-button" data-comment="${esc(mediaId)}">${count} comments</button></div><div class="post-actions"><div class="reaction-wrapper"><button class="${myEmoji?'active':''}" data-reaction-tray-toggle="${esc(mediaId)}">${myEmoji?`<span class="post-active-emoji">${myEmoji}</span>`:'<svg class="post-action-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 10.3c0 5.5-8.8 10.7-8.8 10.7S3.2 15.8 3.2 10.3A4.3 4.3 0 0 1 12 8a4.3 4.3 0 0 1 8.8 2.3z"/></svg>'} <span>React</span></button><div class="reaction-tray hidden" data-reaction-tray="${esc(mediaId)}">${['❤️', '👍', '😂', '😮', '🔥', '🎉'].map(em => `<button class="reaction-tray-emoji ${userRx.includes(em)?'active':''}" data-reaction="${esc(mediaId)}" data-emoji="${em}" title="${em}">${em}</button>`).join('')}</div></div><button data-comment="${esc(mediaId)}"><svg class="post-action-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 2v-6.5A7.5 7.5 0 1 1 20 11.5z"/></svg> <span>Comment</span></button><button ${shown.length>1?`data-open-post-files="${encoded}" data-post-files-title="${esc(caption||'Post files')}"`:`data-open-album="${encoded}"`}><svg class="post-action-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg> <span>View ${shown.length>1?`all ${shown.length} items`:'photo'}</span></button></div><div class="comments-thread" data-thread-host="${esc(mediaId)}"></div></article>`}).join('')}</div>`}
  function renderReactorsList(){const body=$('#reactors-body'),reactions=reactorsDialogData.reactions,counts=reactorsDialogData.counts,filter=reactorsDialogData.filter,total=Object.values(counts).reduce((sum,value)=>sum+Number(value||0),0),emojis=Object.keys(counts).filter(emoji=>Number(counts[emoji])>0),visible=filter==='all'?reactions:reactions.filter(reaction=>reaction.emoji===filter);$('#reactors-subtitle').textContent=`${total} ${total===1?'reaction':'reactions'} on this post`;
    const filters=[['all',`All ${total}`],...emojis.map(emoji=>[emoji,`${emoji} ${counts[emoji]}`])];
    body.innerHTML=`<div class="reactors-filters" role="group" aria-label="Filter reactions">${filters.map(([emoji,label])=>`<button type="button" class="reactors-filter ${filter===emoji?'active':''}" data-reactor-filter="${esc(emoji)}">${esc(label)}</button>`).join('')}</div>${visible.length?`<div class="reactors-list">${[...visible].reverse().map(reaction=>`<div class="reactor-row"><span class="reactor-emoji">${esc(reaction.emoji||'')}</span><div class="reactor-info"><b>${esc(reaction.display_name||reaction.username||reaction.source_id||'Someone')}${reaction.is_own?' <small>(You)</small>':''}</b><span>${esc(when(reaction.created_at))}</span></div></div>`).join('')}</div>`:'<p class="reactors-empty">No reactions yet.</p>'}`;
  }
  async function openPostReactors(mediaId){if(!mediaId)return;const request=++reactorsDialogRequest,dialog=$('#reactors-dialog');reactorsDialogData={reactions:[],counts:{},filter:'all'};$('#reactors-title').textContent='Reactions';$('#reactors-subtitle').textContent='Loading reactions…';$('#reactors-body').innerHTML='<div class="reactors-loading">Loading reactions…</div>';if(!dialog.open)dialog.showModal();try{const result=await api(`/api/media/${encodeURIComponent(mediaId)}/reactions?${dqs({scope:'post'})}`);if(request!==reactorsDialogRequest||!dialog.open)return;reactorsDialogData={reactions:Array.isArray(result.reactions)?result.reactions:[],counts:result.counts&&typeof result.counts==='object'?result.counts:{},filter:'all'};$('#reactors-title').textContent='Reactions';renderReactorsList()}catch(error){if(request!==reactorsDialogRequest||!dialog.open)return;$('#reactors-subtitle').textContent='Could not load reactions';$('#reactors-body').innerHTML=`<div class="reactors-loading error">${esc(error.message||'Could not load reactions')}<button type="button" class="button subtle" data-reactors-retry="${esc(mediaId)}">Try again</button></div>`}}
  document.addEventListener('click',e=>{const open=e.target.closest('[data-post-reactors]');if(open){void openPostReactors(open.dataset.postReactors);return}const filter=e.target.closest('[data-reactor-filter]');if(filter){reactorsDialogData.filter=filter.dataset.reactorFilter||'all';renderReactorsList();return}const retry=e.target.closest('[data-reactors-retry]');if(retry)void openPostReactors(retry.dataset.reactorsRetry)});
  $('#reactors-dialog')?.addEventListener('close',()=>{reactorsDialogRequest++});

  function reelPickerMarkup(label,shelf){const sectionNames={'for-you':'Reels',shared:'Shared folders',backups:'Phone backups'},shelfNames={saved:'Saved',liked:'Liked',reposts:'Reposts',history:'Watch history'},currentSection=sectionNames[state.reelSection]||label||'Reels',currentShelf=shelf==='feed'?'Collections':(shelfNames[shelf]||'Collections'),sectionChoices=[['for-you','For you'],['shared','Shared folders'],['backups','Phone backups']],shelfChoices=[['saved','Saved'],['liked','Liked'],['reposts','Reposts'],['history','Watch history']],chevron='<svg class="reel-section-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>',refreshIcon='<svg class="reel-refresh-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/></svg>';return `<div class="reel-tabs"><div><div class="reel-tab-left"><div class="reel-section-picker"><button class="pill reel-section-trigger" data-reel-section-trigger aria-label="Choose reel source" aria-expanded="false">${esc(currentSection)}${chevron}</button><div id="reel-section-menu" class="reel-section-menu hidden" role="menu"><span class="reel-menu-label">Reels from</span>${sectionChoices.map(([value,title])=>`<button type="button" role="menuitem" data-reel-section="${value}" class="${state.reelSection===value?'selected':''}">${title}</button>`).join('')}</div></div><div class="reel-shelf-picker"><button class="pill reel-section-trigger" data-reel-shelf-trigger aria-label="Open reel collections" aria-expanded="false">${currentShelf}${chevron}</button><div id="reel-shelf-menu" class="reel-section-menu reel-shelf-menu hidden" role="menu"><span class="reel-menu-label">Your reel collections</span>${shelfChoices.map(([value,title])=>`<button type="button" role="menuitem" data-reel-shelf="${value}" class="${shelf===value?'selected':''}">${title}</button>`).join('')}</div></div></div></div><button class="button subtle reel-refresh" data-reel-refresh aria-label="Refresh reels" title="Refresh reels">${refreshIcon}</button></div>`}
  function localRepostKey(reel){return `pb_web_reposts_${state.device||'default'}`}
  function reelIsReposted(reel){if(reel?.user_has_reposted)return true;const shareId=String(reel?.share_id??'');if(!shareId)return false;try{return (JSON.parse(localStorage.getItem(localRepostKey(reel))||'[]')||[]).includes(shareId)}catch{return false}}
  function setLocalRepostState(reel,reposted){if(!reel)return;const shareId=String(reel.share_id??'');if(!shareId)return;try{const key=localRepostKey(reel),ids=new Set(JSON.parse(localStorage.getItem(key)||'[]'));if(reposted)ids.add(shareId);else ids.delete(shareId);localStorage.setItem(key,JSON.stringify([...ids]))}catch{}}
  function reelEmptyMessage(shelf,section){const messages={saved:'No saved reels yet. Save a reel to keep it here.',liked:'No liked reels yet. Like a reel and it will appear here.',reposts:'No reposts yet. Repost a reel to share it with another device.',history:'No watch history yet. Reels you watch long enough will appear here.'};return messages[shelf]||(section==='shared'?'No shared-folder videos are available for this device.':section==='backups'?'No backed-up videos are available on this device.':'No reels are available yet. Back up or share videos to build your reel library.')}
  function reelCollectionCard(reel,index){const author=reel.is_repost?(reel.original_author?.display_name||reel.shared_by||'Reposted reel'):(reel.shared_by||reel.display_name||reel.original_author?.display_name||'Your library'),caption=reel.caption||itemName(reel)||'Video',watchedAt=reel.watched_at||reel.saved_at||reel.created_at,thumb=thumbPath(reel,!!reel.shared),badge=state.reelShelf==='history'?'history':state.reelShelf==='saved'?'save':state.reelShelf==='liked'?'like':'repost',poster=thumb?'<img loading="lazy" src="'+esc(thumb)+'" alt="" onerror="this.style.opacity=0">':'<span class="reel-collection-placeholder">▶</span>';return '<article class="reel-collection-card"><button class="reel-collection-open" type="button" data-reel-library-open="'+index+'" aria-label="Play '+esc(caption)+' by '+esc(author)+'"><span class="reel-collection-poster">'+poster+'</span><span class="reel-collection-gradient"></span><span class="reel-collection-badge" aria-hidden="true">'+reelActionIcon(badge,badge==='like')+'</span><span class="reel-collection-meta"><span class="reel-collection-author"><span>'+esc(author.slice(0,1).toUpperCase())+'</span><b>'+esc(author)+'</b></span><p>'+esc(state.reelShelf==='history'&&watchedAt?'Watched '+when(watchedAt):caption)+'</p></span></button>'+(state.reelShelf==='history'?'<button class="reel-collection-remove" type="button" data-reel-history-grid-remove="'+index+'" aria-label="Remove '+esc(caption)+' from watch history" title="Remove from watch history">'+reelActionIcon('remove')+'</button>':'')+'</article>'}
  function trackReelWatch(video,reel,force=false){if(!video||!reel?.share_id)return;const key=String(reel.reel_id||reel.share_id);let watch=state.reelWatch.get(video);if(!watch||watch.key!==key){watch={key,seconds:0,lastAt:null,recorded:false};state.reelWatch.set(video,watch)}const now=performance.now();if(watch.lastAt!==null&&(force||!video.paused)){const delta=(now-watch.lastAt)/1000;if(delta>0&&delta<=1.5)watch.seconds+=delta}watch.lastAt=video.paused?null:now;const duration=Number(video.duration||reel.duration_sec||0),qualified=duration>20?watch.seconds>=10:duration>0&&duration<5?watch.seconds>0:duration>=5&&duration<=20?watch.seconds>=5:false;if(qualified&&!watch.recorded){watch.recorded=true;api('/api/reels/history',{method:'POST',body:{device_id:state.device,events:[{reel_id:String(reel.reel_id||reel.share_id),share_id:Number(reel.share_id),media_id:reel.media_id??null,watch_time_sec:watch.seconds,duration_sec:duration}]}}).catch(()=>{watch.recorded=false})}}
  function removeReelFromCurrentShelf(reel){const index=state.reels.indexOf(reel),dialog=$('#reel-library-viewer'),viewerOpen=!!dialog?.open;if(viewerOpen||state.activeVideo)stopReelPlayback();if(index>=0)state.reels.splice(index,1);if(state.reelShelf==='feed'){if(!state.reels.length)void reelsPage('feed').catch(fail);else renderPage().catch(fail);return}renderReelCollection(({saved:'Saved',liked:'Liked',reposts:'Reposts',history:'Watch History'})[state.reelShelf]||'Reels');if(viewerOpen){if(state.reels.length)openReelLibraryAt(Math.min(Math.max(index,0),state.reels.length-1));else dialog.close()}}
  function reelFeedUrl(offset){const paths={saved:'/api/reels/saved',liked:'/api/reels/liked',reposts:'/api/reels/reposted',history:'/api/reels/history'};const collection=state.reelShelf!=='feed';const path=collection?paths[state.reelShelf]||paths.saved:state.reelSection==='for-you'?'/api/reels':'/api/reels/shared-backups';return `${path}?${dqs({offset,limit:collection?24:12,...(!collection?{seed:state.reelSeed,...(state.reelSection!=='for-you'?{source:state.reelSection}:{})}:{})})}`}
  function reelAuthorIds(reel){return [reel.original_author?.device_id,reel.shared_by_device_id,reel.source_key,reel.reposted_by?.device_id].filter(Boolean).map(String)}
  function reelAuthorNames(reel){return [reel.is_repost?reel.original_author?.display_name:null,reel.shared_by,reel.display_name,reel.original_author?.display_name,reel.reposted_by?.display_name].filter(Boolean).map(name=>String(name).trim().toLocaleLowerCase())}
  function reelMatchesAuthor(reel,filter=state.reelAuthorFilter){if(!filter)return true;return reelAuthorIds(reel).includes(String(filter.id))||reelAuthorNames(reel).includes(String(filter.name||'').trim().toLocaleLowerCase())}
  function reelCaptionText(reel){return String(reel.caption||'').trim()}
  function reelMatchesCaption(reel,filter=state.reelCaptionFilter){if(!filter)return true;const text=reelCaptionText(reel);if(filter.is_empty)return !text;return text.toLocaleLowerCase()===String(filter.caption||'').trim().toLocaleLowerCase()}
  function reelMatchesFilters(reel){return reelMatchesAuthor(reel)&&reelMatchesCaption(reel)}
  function renderReelCards(){return state.reels.map((reel,index)=>({reel,index})).filter(({reel})=>reelMatchesFilters(reel)).map(({reel,index})=>reelMarkup(reel,index)).join('')}
  function renderReelFeed(){const hasVisible=state.reels.some(reel=>reelMatchesFilters(reel));const authorFilter=state.reelAuthorFilter,captionFilter=state.reelCaptionFilter;const hasFilter=!!(authorFilter||captionFilter);let filterBar='',emptyFilterMsg='';if(authorFilter&&captionFilter){filterBar=`<div class="reel-author-filter-bar"><span>Reels from <b>${esc(authorFilter.name)}</b> with ${captionFilter.is_empty?'<b>No caption</b>':`caption <b>“${esc(captionFilter.label)}”</b>`}</span><button class="button subtle" data-reel-filter-clear-all>Show all reels</button></div>`;emptyFilterMsg=`No reels from ${esc(authorFilter.name)} with ${captionFilter.is_empty?'no caption':`caption “${esc(captionFilter.label)}”`} in the loaded videos yet.`}else if(captionFilter){filterBar=`<div class="reel-author-filter-bar reel-caption-filter-bar"><span>Reels with ${captionFilter.is_empty?'<b>No caption</b>':`caption <b>“${esc(captionFilter.label)}”</b>`}</span><button class="button subtle" data-reel-caption-clear>Show all reels</button></div>`;emptyFilterMsg=`No reels with ${captionFilter.is_empty?'no caption':`caption “${esc(captionFilter.label)}”`} in the loaded videos yet.`}else if(authorFilter){filterBar=`<div class="reel-author-filter-bar"><span>Reels from <b>${esc(authorFilter.name)}</b></span><button class="button subtle" data-reel-author-clear>Show all reels</button></div>`;emptyFilterMsg=`No reels from ${esc(authorFilter.name)} in the loaded videos yet.`}content.innerHTML=`<div class="reels-page ${hasFilter?'has-author-filter has-caption-filter':''}">${reelPickerMarkup(state.reelSection==='shared'?'Shared folders':state.reelSection==='backups'?'Phone backups':'Reels','feed')}${filterBar}<div class="reels-feed" id="reels-feed">${hasVisible?renderReelCards():hasFilter?`<div class="empty reel-filter-empty">${emptyFilterMsg}</div>`:state.reels.length?'':`<div class="empty">${reelEmptyMessage('feed',state.reelSection)}</div>`}${state.reelsHasMore?'<div id="reels-sentinel" class="reels-sentinel">Loading more reels…</div>':state.reels.length?'<div id="reels-sentinel" class="reels-sentinel">You’re all caught up</div>':''}</div></div>`;if(state.reels.length||state.reelsHasMore)observeReels()}
  async function reelsPage(shelf=state.reelShelf, seed=Date.now()){if(state.collectionObserver){state.collectionObserver.disconnect();state.collectionObserver=null}$('#reel-library-viewer')?.close();stopReelPlayback();state.reels=[];state.reelsOffset=0;state.reelsHasMore=true;state.reelsLoading=false;state.reelShelf=shelf;state.reelSaved=shelf==='saved';state.reelAdvancePending=false;state.reelSeed=seed;const names={feed:state.reelSection==='shared'?'Shared folders':state.reelSection==='backups'?'Phone backups':'Reels',saved:'Saved Reels',liked:'Liked Reels',reposts:'Reposts',history:'Watch History'},label=names[shelf]||'Reels';if(shelf==='feed'&&state.customReels){state.reels=state.customReels;state.customReels=null;state.reelsHasMore=false;renderReelFeed();return}const res=await api(reelFeedUrl(0));state.reels=res.reels||[];state.reelsOffset=Number.isFinite(Number(res.next_offset))?Number(res.next_offset):state.reels.length;state.reelsHasMore=!!res.has_more;if(shelf==='feed'){renderReelFeed();return}renderReelCollection(label)}
  function renderReelCollection(label){if(state.collectionObserver){state.collectionObserver.disconnect();state.collectionObserver=null}const descriptions={saved:'Reels you bookmarked for later.',liked:'Reels you reacted to.',reposts:'Reels you shared with other devices.',history:'Reels you watched long enough to revisit.'};const scroll=`<div class="reel-library-scroll" id="reel-library-scroll"><header class="reel-collection-heading"><div><h2>${esc(label)}</h2><p>${descriptions[state.reelShelf]}</p></div></header>${state.reels.length?`<div class="reel-collection-grid" id="reel-library-grid">${state.reels.map(reelCollectionCard).join('')}</div><div class="reel-collection-sentinel" id="reel-collection-sentinel">${state.reelsHasMore?'Loading more reels…':'You’re all caught up'}</div>`:`<div class="empty reel-collection-empty">${reelEmptyMessage(state.reelShelf,state.reelSection)}</div>`}</div>`;const shelfName={saved:'Saved',liked:'Liked',reposts:'Reposts',history:'Watch history'}[state.reelShelf];content.innerHTML=`<div class="reels-page reel-library-page">${reelPickerMarkup(shelfName,state.reelShelf)}${scroll}</div>`;const root=$('#reel-library-scroll'),sentinel=$('#reel-collection-sentinel');if(root&&sentinel&&state.reelsHasMore){state.collectionObserver=new IntersectionObserver(entries=>{if(entries.some(x=>x.isIntersecting))loadMoreReelCollection()},{root,rootMargin:'240px 0px'});state.collectionObserver.observe(sentinel)}}
  function loadMoreReelCollection(){if(state.reelsLoading)return state.collectionLoadPromise||Promise.resolve();if(!state.reelsHasMore||state.reelShelf==='feed')return Promise.resolve();state.reelsLoading=true;const sentinel=$('#reel-collection-sentinel');if(sentinel)sentinel.textContent='Loading more reels…';state.collectionLoadPromise=(async()=>{try{const res=await api(reelFeedUrl(state.reelsOffset)),known=new Set(state.reels.map(x=>String(x.reel_id||x.share_id))),fresh=(res.reels||[]).filter(x=>!known.has(String(x.reel_id||x.share_id)));const start=state.reels.length;state.reels.push(...fresh);state.reelsOffset=Number.isFinite(Number(res.next_offset))?Number(res.next_offset):state.reelsOffset+(res.reels||[]).length;state.reelsHasMore=!!res.has_more;const grid=$('#reel-library-grid');if(grid&&fresh.length)grid.insertAdjacentHTML('beforeend',fresh.map((r,i)=>reelCollectionCard(r,start+i)).join(''));const player=$('#reel-library-player'),sentinelInPlayer=$('#reel-library-sentinel');if(player&&sentinelInPlayer&&fresh.length){sentinelInPlayer.insertAdjacentHTML('beforebegin',fresh.map((r,i)=>reelMarkup(r,start+i)).join(''));observeReelLibrary()}if(sentinel)sentinel.textContent=state.reelsHasMore?'Scroll for more reels':'You’re all caught up';if(state.reelsHasMore&&fresh.length===0&&sentinel){sentinel.textContent='No more reels';state.reelsHasMore=false;state.collectionObserver?.disconnect()}if($('#reel-library-viewer')?.open)updateReelLibraryPosition()}catch(err){if(sentinel)sentinel.textContent='Could not load more reels. Scroll to retry.';fail(err)}finally{state.reelsLoading=false;state.collectionLoadPromise=null}})();return state.collectionLoadPromise}
  function updateReelLibraryPosition(){const host=$('#reel-library-player'),cards=[...(host?.querySelectorAll('[data-reel-card]')||[])];if(!cards.length)return;let best=0,distance=Infinity;const mid=host.scrollTop+host.clientHeight/2;cards.forEach((card,i)=>{const d=Math.abs(card.offsetTop+card.offsetHeight/2-mid);if(d<distance){distance=d;best=i}});state.reelLibraryIndex=Number(cards[best].dataset.reelCard);$('#reel-library-position').textContent=`${state.reelLibraryIndex+1} / ${state.reels.length}`}
  function observeReelLibrary(){const host=$('#reel-library-player');if(!host)return;let frame=0;const sync=()=>{if(frame)return;frame=requestAnimationFrame(()=>{frame=0;updateReelLibraryPosition();const cards=[...host.querySelectorAll('[data-reel-card]')];let best=null,score=0;const rect=host.getBoundingClientRect();for(const card of cards){const r=card.getBoundingClientRect(),visible=Math.max(0,Math.min(r.bottom,rect.bottom)-Math.max(r.top,rect.top)),ratio=visible/Math.max(1,r.height);if(ratio>score){best=card;score=ratio}}const selected=score>=.5?best:null;for(const card of cards){const video=card.querySelector('video');if(!video)continue;if(!state.reelListeners.has(video)){state.reelListeners.add(video);const reel=state.reels[Number(card.dataset.reelCard)];video.addEventListener('waiting',()=>card.classList.add('loading-video'));video.addEventListener('loadedmetadata',()=>applyReelPlaybackRate(video,effectiveReelRateForVideo(video)));video.addEventListener('timeupdate',()=>{const seek=card.querySelector('[data-reel-seek]'),time=card.querySelector('[data-reel-time]');if(seek&&video.duration)seek.value=String(Math.round(video.currentTime/video.duration*1000));if(time)time.textContent=`${formatMediaTime(video.currentTime)} / ${formatMediaTime(video.duration)}`;trackReelWatch(video,state.reels[Number(card.dataset.reelCard)])});video.addEventListener('play',()=>{state.activeVideo=video;applyReelPlaybackRate(video,effectiveReelRateForVideo(video));trackReelWatch(video,state.reels[Number(card.dataset.reelCard)]);const b=card.querySelector('[data-reel-control=toggle]');if(b){b.innerHTML=reelControlIcon('toggle',false);b.setAttribute('aria-label','Pause reel')}});video.addEventListener('pause',()=>{if(reelHoldSession?.video===video)endReel2xHold(false);trackReelWatch(video,state.reels[Number(card.dataset.reelCard)],true);card.classList.remove('is-playing');const b=card.querySelector('[data-reel-control=toggle]');if(b){b.innerHTML=reelControlIcon('toggle',true);b.setAttribute('aria-label','Play reel')}});video.addEventListener('volumechange',()=>syncReelMuteControl(card,video.muted));video.addEventListener('playing',()=>{applyReelPlaybackRate(video,effectiveReelRateForVideo(video));trackReelWatch(video,state.reels[Number(card.dataset.reelCard)]);card.classList.remove('loading-video','needs-tap','failed');card.classList.add('is-playing')});video.addEventListener('error',()=>{card.classList.remove('loading-video','is-playing');card.classList.add('failed')});video.addEventListener('ended',()=>{const r=state.reels[Number(card.dataset.reelCard)];if(r){trackReelWatch(video,r,true);api('/api/reels/telemetry',{method:'POST',body:{device_id:state.device,events:[{share_id:r.share_id,media_id:r.media_id,watch_time_ms:Math.round(video.currentTime*1000),duration_ms:Math.round(video.duration*1000),completed:true}]}}).catch(()=>{});if(state.reelAutoScroll)advanceReel(video)}})}if(card===selected&&!card.classList.contains('user-paused')){state.activeVideo=video;video.muted=state.reelMuted;video.loop=!state.reelAutoScroll;applyReelPlaybackRate(video,effectiveReelRateForVideo(video));if(!video.src){video.src=video.dataset.videoSrc;video.load()}video.play().then(()=>card.classList.add('is-playing')).catch(()=>card.classList.add('needs-tap'))}else if(!video.paused)video.pause()}const sentinel=$('#reel-library-sentinel');if(sentinel&&sentinel.getBoundingClientRect().top<rect.bottom+500&&state.reelsHasMore)void loadMoreReelCollection()})};host.onscroll=()=>{if(reelHoldSession)endReel2xHold(reelHoldSession.active);closeReelSpeedMenu();sync()};host.onwheel=e=>{if(Math.abs(e.deltaX)>Math.abs(e.deltaY))return;e.preventDefault();host.scrollBy({top:e.deltaY||e.deltaY*2,behavior:'auto'})};host.ontouchstart=null;sync()}
  function moveReelLibrary(delta){const host=$('#reel-library-player'),next=Math.max(0,Math.min(state.reels.length-1,state.reelLibraryIndex+delta)),unit=host?.querySelector(`[data-reel-card="${next}"]`);if(unit)unit.scrollIntoView({behavior:'smooth',block:'start'});else if(delta>0&&state.reelsHasMore)void loadMoreReelCollection()}
  function openReelLibraryAt(index){if(index<0||index>=state.reels.length)return;if(state.activeVideo)stopReelPlayback();state.reelLibraryIndex=index;state.reelAdvancePending=false;const dialog=$('#reel-library-viewer'),host=$('#reel-library-player');host.innerHTML=state.reels.map((r,i)=>reelMarkup(r,i)).join('')+(state.reelsHasMore?'<div id="reel-library-sentinel" class="reels-sentinel">Scroll for more reels</div>':'');if(!dialog.open)dialog.showModal();host.scrollTop=0;requestAnimationFrame(()=>{const target=host.querySelector(`[data-reel-card="${index}"]`);if(target)host.scrollTop+=target.getBoundingClientRect().top-host.getBoundingClientRect().top;updateReelLibraryPosition();observeReelLibrary()})}

  function reelMarkup(r,i){const path=r.custom_selection?previewUrl(r):`/api/share/${r.share_id}/preview?${qs({device_id:state.device,token:state.key})}`;const poster=r.custom_selection?thumbPath(r,!!r.shared):`/api/share/${r.share_id}/thumbnail?${qs({device_id:state.device,token:state.key})}`;const liked=(r.user_reactions||[]).includes('❤️'),saved=!!r.is_saved;const likes=Object.values(r.reaction_counts||{}).reduce((n,x)=>n+Number(x||0),0),autoScrollLabel=`Auto-scroll reels ${state.reelAutoScroll?'on':'off'}`,speedLabel=formatReelSpeed(state.reelPlaybackRate),authorName=r.is_repost?(r.original_author?.display_name||r.shared_by||r.display_name||'Your library'):(r.shared_by||r.display_name||r.original_author?.display_name||'Your library'),authorId=r.original_author?.device_id||r.shared_by_device_id||r.source_key||r.reposted_by?.device_id||'';const rawCaption=String(r.caption||'').trim(),hasCaption=rawCaption.length>0,captionTitle=hasCaption?'Filter reels with this caption':'Filter reels with no caption',captionHtml=`<button class="reel-caption-filter${hasCaption?'':' is-empty'}" type="button" data-reel-caption-filter="${esc(rawCaption)}" data-reel-caption-empty="${hasCaption?'0':'1'}" title="${esc(captionTitle)}" aria-label="${esc(captionTitle)}">${hasCaption?esc(r.caption):'<span class="reel-no-caption">No caption</span>'}</button>`;const speedMenuHtml=speedMenuOptionsHtml(state.reelPlaybackRate,'data-reel-speed');return `<article class="reel-unit" data-reel-unit><div class="reel-media"><article class="reel-card" data-reel-card="${i}" data-media-id="${esc(r.media_id||'')}"><video playsinline muted ${state.reelAutoScroll?"":"loop"} preload="none" poster="${esc(poster)}" data-video-src="${esc(path)}"></video><div class="reel-2x-badge" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 17V7l7 5-7 5zm9 0V7l7 5-7 5z"/></svg><span>2× speed</span></div><div class="reel-loading">Loading video…</div><div class="reel-error">This video could not be loaded.</div><button class="reel-play-toggle" data-play-toggle aria-label="Play video">${reelControlIcon('toggle',true)}</button><div class="reel-gradient"></div><div class="reel-controls"><input type="range" min="0" max="1000" value="0" step="1" data-reel-seek aria-label="Seek in reel"><div><button data-reel-control="toggle" aria-label="Pause reel">${reelControlIcon('toggle')}</button><button data-reel-control="mute" aria-label="Toggle reel sound">${reelControlIcon('mute',false,state.reelMuted)}</button><span data-reel-time>0:00 / 0:00</span><button data-reel-control="auto-scroll" class="${state.reelAutoScroll?'active':''}" aria-pressed="${state.reelAutoScroll}" title="${autoScrollLabel}" aria-label="${autoScrollLabel}">${reelControlIcon('autoScroll')}</button><div class="reel-speed-picker"><button type="button" data-reel-control="speed" class="${state.reelPlaybackRate!==1?'active':''}" aria-label="Playback speed (${esc(speedLabel)})" aria-haspopup="menu" aria-expanded="false" title="Playback speed">${esc(speedLabel)}</button><div class="reel-speed-menu hidden" role="menu" aria-label="Playback speed options">${speedMenuHtml}</div></div><button data-reel-control="fullscreen" aria-label="Open reel fullscreen">${reelControlIcon('fullscreen')}</button></div></div></article></div><aside class="reel-sidebar"><div class="reel-info"><b>${r.custom_selection?esc(authorName):`<button class="reel-author-filter" type="button" data-reel-author-filter="${esc(authorId)}" data-reel-author-name="${esc(authorName)}" ${authorId?'':'disabled'}>${esc(authorName)}</button>`}</b><p>${captionHtml}</p></div>${r.custom_selection?'':`<div class="reel-actions"><button class="${liked?'active':''}" data-reel-action="like" title="Like" aria-label="Like"><span class="reel-icon">${reelActionIcon('like',liked)}</span><span class="reel-action-label">Like</span><small data-reel-like-count>${likes||''}</small></button><button class="${saved?'active':''}" data-reel-action="save" title="${saved?'Remove from saved reels':'Save reel'}" aria-label="${saved?'Remove from saved reels':'Save reel'}" aria-pressed="${saved}"><span class="reel-icon">${reelActionIcon('save',saved)}</span><span class="reel-action-label">${saved?'Saved':'Save'}</span></button><button data-reel-action="comments" title="Comments" aria-label="Comments"><span class="reel-icon">${reelActionIcon('comments')}</span><span class="reel-action-label">Comments</span><small>${Number(r.comment_count||0)||''}</small></button><button class="${reelIsReposted(r)?'active':''}" data-reel-action="repost" title="Share" aria-label="Share"><span class="reel-icon">${reelActionIcon('repost',reelIsReposted(r))}</span><span class="reel-action-label">Share</span><small>${Number(r.repost_count||0)||''}</small></button></div>`}${state.reelShelf==='history'?`<button class="reel-history-remove" data-reel-action="history-remove" title="Remove from watch history" aria-label="Remove from watch history">${reelActionIcon('remove')}</button>`:''}<div class="comments-thread reel-comments" data-thread-host="${esc(r.media_id||'')}"></div></aside></article>`}
  function scrollReelUnitIntoView(unit,behavior='smooth'){
    const feed=$('#reels-feed');if(!feed||!unit)return;
    const feedRect=feed.getBoundingClientRect(),unitRect=unit.getBoundingClientRect();
    const top=Math.max(0,Math.min(feed.scrollHeight-feed.clientHeight,feed.scrollTop+unitRect.top-feedRect.top));
    feed.scrollTo({top,behavior});
  }
  function revealReelControls(card){
    if(!card?.matches('.reel-card')||card.classList.contains('is-fast-forwarding'))return;
    card.classList.add('controls-visible');const old=reelControlTimers.get(card);if(old)clearTimeout(old);
    reelControlTimers.set(card,setTimeout(()=>{if(!card.classList.contains('speed-menu-open'))card.classList.remove('controls-visible');reelControlTimers.delete(card)},2000));
  }
  for(const eventName of ['pointerover','pointermove','pointerdown'])document.addEventListener(eventName,e=>{
    if(e.pointerType==='touch'&&eventName==='pointermove')return;
    const card=e.target.closest?.('.reel-card');if(card)revealReelControls(card);
  },{passive:true});
  document.addEventListener('pointerdown',e=>{
    lastReelPointerType=e.pointerType||'';
    if(!e.target.closest?.('.reel-speed-picker'))closeReelSpeedMenu();
    const card=e.target.closest?.('.reel-card');
    if(!card)return;
    if(e.target.closest('.reel-controls,.reel-play-toggle,.reel-speed-menu,button,input,select,a'))return;
    if(e.pointerType==='mouse'&&e.button!==0)return;
    if(e.isPrimary===false)return;
    const video=card.querySelector('video');
    if(!video||video.paused||card.classList.contains('failed'))return;
    endReel2xHold(false);
    const session={card,video,pointerId:e.pointerId,pointerType:e.pointerType||'mouse',startX:e.clientX,startY:e.clientY,active:false,cancelled:false,timer:null};
    session.timer=setTimeout(()=>{if(reelHoldSession===session)startReel2xHold(session)},REEL_HOLD_DELAY_MS);
    reelHoldSession=session;
  },{passive:true});
  window.addEventListener('pointermove',e=>{
    if(!reelHoldSession||e.pointerId!==reelHoldSession.pointerId||reelHoldSession.active)return;
    const maxMove=reelHoldSession.pointerType==='touch'?14:24;
    if(Math.hypot(e.clientX-reelHoldSession.startX,e.clientY-reelHoldSession.startY)>maxMove)endReel2xHold(false);
  },{passive:true});
  window.addEventListener('pointerup',e=>{if(reelHoldSession&&e.pointerId===reelHoldSession.pointerId)endReel2xHold(reelHoldSession.active)},true);
  window.addEventListener('pointercancel',e=>{if(reelHoldSession&&e.pointerId===reelHoldSession.pointerId)endReel2xHold(reelHoldSession.active)},true);
  window.addEventListener('blur',()=>endReel2xHold(false));
  document.addEventListener('contextmenu',e=>{
    const card=e.target.closest?.('.reel-card');
    if(!card||e.target.closest('.reel-controls'))return;
    if(reelHoldSession||isReelClickSuppressed(card)||lastReelPointerType==='touch')e.preventDefault();
  });
  async function loadMoreReels(){if(state.reelsLoading||!state.reelsHasMore)return;state.reelsLoading=true;const feed=$('#reels-feed'),sentinel=$('#reels-sentinel');if(sentinel)sentinel.textContent='Loading more reels…';try{const res=await api(reelFeedUrl(state.reelsOffset));if(state.page!=='reels'||!feed?.isConnected||$('#reels-feed')!==feed||!sentinel?.isConnected)return;const fresh=(res.reels||[]).filter(x=>!state.reels.some(y=>String(y.reel_id)===String(x.reel_id)));const start=state.reels.length;state.reels.push(...fresh);state.reelsOffset=Number.isFinite(Number(res.next_offset))?Number(res.next_offset):state.reelsOffset+(res.reels||[]).length;state.reelsHasMore=!!res.has_more;sentinel.insertAdjacentHTML('beforebegin',fresh.map((r,i)=>({reel:r,index:start+i})).filter(({reel})=>reelMatchesFilters(reel)).map(({reel,index})=>reelMarkup(reel,index)).join(''));sentinel.textContent=state.reelsHasMore?'Loading more reels…':'You’re all caught up';if(!fresh.length&&!res.has_more)sentinel.textContent='You’re all caught up';observeReels();if(state.reelAdvancePending&&state.reelAutoScroll){state.reelAdvancePending=false;const fullscreen=document.fullscreenElement||document.webkitFullscreenElement,active=fullscreen?.querySelector?.('video')||state.activeVideo,card=active?.closest('.reel-card');if(card&&fullscreen===card){advanceReel(active)}else{const next=active?.closest('.reel-unit')?.nextElementSibling;if(next?.querySelector('[data-reel-card]'))scrollReelUnitIntoView(next)}}}catch(e){state.reelAdvancePending=false;if(sentinel?.isConnected)sentinel.textContent='Could not load more. Scroll to retry.';fail(e)}finally{state.reelsLoading=false}}
  function advanceFullscreenReel(video){
    const shell=video?.closest('.reel-card'),unit=state.reelFullscreenPlayback?.shell===shell?state.reelFullscreenPlayback.unit:shell?.closest('.reel-unit'),nextUnit=unit?.nextElementSibling,nextCard=nextUnit?.querySelector('[data-reel-card]');
    if(!shell||!nextCard)return false;
    const nextIndex=Number(nextCard.dataset.reelCard),reel=state.reels[nextIndex];if(!reel)return false;
    const path=`/api/share/${reel.share_id}/preview?${qs({device_id:state.device,token:state.key})}`;
    const poster=`/api/share/${reel.share_id}/thumbnail?${qs({device_id:state.device,token:state.key})}`;
    video.pause();
    shell.dataset.reelCard=String(nextIndex);shell.dataset.mediaId=String(reel.media_id||'');
    video.dataset.videoSrc=path;video.poster=poster;video.loop=false;video.muted=state.reelMuted;applyReelPlaybackRate(video,effectiveReelRateForVideo(video));
    shell.classList.remove('user-paused','needs-tap','failed');
    const seek=shell.querySelector('[data-reel-seek]'),time=shell.querySelector('[data-reel-time]');if(seek)seek.value='0';if(time)time.textContent='0:00 / 0:00';
    state.reelFullscreenPlayback={shell,video,feedCard:nextCard,unit:nextUnit,index:nextIndex};state.activeVideo=video;
    video.src=path;video.load();video.play().catch(()=>shell.classList.add('needs-tap'));
    return true;
  }
  function advanceReel(video){
    if(state.reelAdvancePending)return;
    const viewer=$('#reel-library-viewer');
    if(!viewer?.open&&state.reelAutoScroll){const shell=video?.closest('.reel-card'),fullscreen=document.fullscreenElement||document.webkitFullscreenElement;if(fullscreen===shell){if(advanceFullscreenReel(video))return;if(state.reelsHasMore&&!state.reelsLoading){state.activeVideo=video;state.reelAdvancePending=true;void loadMoreReels();return}}}
    state.reelAdvancePending=true;
    const moveNext=()=>{
      if(viewer?.open){const host=$('#reel-library-player'),next=state.reelLibraryIndex+1,unit=host?.querySelector(`[data-reel-card="${next}"]`);if(unit){state.reelAdvancePending=false;unit.scrollIntoView({behavior:'smooth',block:'start'});return}if(state.reelsHasMore){void loadMoreReelCollection().then(()=>{const fresh=host?.querySelector(`[data-reel-card="${state.reelLibraryIndex+1}"]`);if(fresh){state.reelAdvancePending=false;fresh.scrollIntoView({behavior:'smooth',block:'start'})}else state.reelAdvancePending=false});return}state.reelAdvancePending=false;return}
      const unit=video?.closest('.reel-unit'),next=unit?.nextElementSibling;if(next?.querySelector('[data-reel-card]')){state.reelAdvancePending=false;requestAnimationFrame(()=>requestAnimationFrame(()=>scrollReelUnitIntoView(next)));return}
      if(state.reelsHasMore&&!state.reelsLoading){state.activeVideo=video;void loadMoreReels();return}state.reelAdvancePending=false;
    };
    const native=!!video?.webkitDisplayingFullscreen,fullscreen=document.fullscreenElement||document.webkitFullscreenElement;
    if(!native&&!fullscreen){moveNext();return}
    video?.closest('.reel-card')?.classList.add('user-paused');pauseAllVideos();state.activeVideo=null;
    const exit=async()=>{try{if(native&&video?.webkitExitFullscreen)video.webkitExitFullscreen();else if(document.fullscreenElement&&document.exitFullscreen)await document.exitFullscreen();else if(document.webkitFullscreenElement&&document.webkitExitFullscreen)document.webkitExitFullscreen()}catch{}let attempts=0;const waitUntilExited=()=>{const still=!!(video?.webkitDisplayingFullscreen||document.fullscreenElement||document.webkitFullscreenElement);if(!still){state.reelAdvancePending=false;requestAnimationFrame(()=>requestAnimationFrame(moveNext));return}if(++attempts<40){setTimeout(waitUntilExited,50);return}state.reelAdvancePending=false;showToast('Exit fullscreen to continue to the next reel')};waitUntilExited()};void exit();
  }
  function restoreFullscreenReelPosition(){
    const context=state.reelFullscreenPlayback;if(!context)return;
    const fullscreen=document.fullscreenElement||document.webkitFullscreenElement;if(fullscreen===context.shell)return;
    state.reelFullscreenPlayback=null;
    if(!context.unit?.isConnected||!context.feedCard?.isConnected)return;
    const inlineVideo=context.feedCard.querySelector('video');if(!inlineVideo)return;
    const expected=inlineVideo.dataset.videoSrc;inlineVideo.loop=!state.reelAutoScroll;inlineVideo.muted=state.reelMuted;applyReelPlaybackRate(inlineVideo,effectiveReelRateForVideo(inlineVideo));
    const desiredUrl=new URL(expected,location.href).href;
    const resume=()=>{applyReelPlaybackRate(inlineVideo,effectiveReelRateForVideo(inlineVideo));if(Number.isFinite(context.video.currentTime)&&inlineVideo.duration)inlineVideo.currentTime=Math.min(context.video.currentTime,Math.max(0,inlineVideo.duration-.05));state.activeVideo=inlineVideo;inlineVideo.play().catch(()=>context.feedCard.classList.add('needs-tap'))};
    if(inlineVideo.src!==desiredUrl){inlineVideo.src=expected;inlineVideo.load()}
    if(inlineVideo.readyState>=1)resume();else inlineVideo.addEventListener('loadedmetadata',resume,{once:true});
    requestAnimationFrame(()=>requestAnimationFrame(()=>scrollReelUnitIntoView(context.unit)));
  }
  document.addEventListener('fullscreenchange',restoreFullscreenReelPosition);
  document.addEventListener('webkitfullscreenchange',restoreFullscreenReelPosition);
  function observeReels(){const feed=$('#reels-feed');if(!feed)return;if(state.reelObserver)state.reelObserver.disconnect();const bound=state.reelListeners;const activate=video=>{if(!video)return;feed.querySelectorAll('video').forEach(other=>{if(other!==video){other.pause();other.closest('.reel-card')?.classList.remove('is-playing')}});state.activeVideo=video;video.muted=state.reelMuted;video.loop=!state.reelAutoScroll;applyReelPlaybackRate(video,effectiveReelRateForVideo(video));const card=video.closest('.reel-card');syncReelMuteControl(card,state.reelMuted);if(!video.src){video.src=video.dataset.videoSrc;video.load()}video.play().then(()=>card?.classList.add('is-playing')).catch(()=>card?.classList.add('needs-tap'))};const sync=()=>{const cards=[...feed.querySelectorAll('[data-reel-card]')];const fr=feed.getBoundingClientRect(),mid=fr.top+fr.height/2;let best=null,bestScore=0;for(const card of cards){const r=card.getBoundingClientRect(),visible=Math.max(0,Math.min(r.bottom,fr.bottom)-Math.max(r.top,fr.top)),ratio=visible/Math.max(1,r.height),score=ratio/(1+Math.abs((r.top+r.height/2)-mid)/Math.max(1,fr.height));if(ratio>=.5&&score>bestScore){best=card;bestScore=score}}const video=best&&$('video',best);if(video&&!best.classList.contains('user-paused'))activate(video);else{feed.querySelectorAll('video').forEach(v=>{v.pause();v.closest('.reel-card')?.classList.remove('is-playing')});state.activeVideo=null}};state.reelObserver=new IntersectionObserver(entries=>{for(const entry of entries){if(entry.target.id==='reels-sentinel'){if(entry.isIntersecting)loadMoreReels();continue}const card=entry.target,video=$('video',card);if(video&&!bound.has(video)){bound.add(video);video.addEventListener('waiting',()=>{card.classList.add('loading-video');const watch=state.reelWatch.get(video);if(watch)watch.lastAt=null});video.addEventListener('loadedmetadata',()=>applyReelPlaybackRate(video,effectiveReelRateForVideo(video)));video.addEventListener('timeupdate',()=>{const seek=card.querySelector('[data-reel-seek]'),time=card.querySelector('[data-reel-time]');if(seek&&video.duration)seek.value=String(Math.round(video.currentTime/video.duration*1000));if(time)time.textContent=`${formatMediaTime(video.currentTime)} / ${formatMediaTime(video.duration)}`;trackReelWatch(video,state.reels[Number(card.dataset.reelCard)])});video.addEventListener('play',()=>{applyReelPlaybackRate(video,effectiveReelRateForVideo(video));trackReelWatch(video,state.reels[Number(card.dataset.reelCard)]);const b=card.querySelector('[data-reel-control=toggle]');if(b){b.innerHTML=reelControlIcon('toggle',false);b.setAttribute('aria-label','Pause reel')}});video.addEventListener('pause',()=>{if(reelHoldSession?.video===video)endReel2xHold(false);trackReelWatch(video,state.reels[Number(card.dataset.reelCard)],true);card.classList.remove('is-playing');const b=card.querySelector('[data-reel-control=toggle]');if(b){b.innerHTML=reelControlIcon('toggle',true);b.setAttribute('aria-label','Play reel')}});video.addEventListener('volumechange',()=>{if(state.activeVideo===video){state.reelMuted=video.muted;localStorage.setItem('pb_reel_muted',String(video.muted))}syncReelMuteControl(card,video.muted)});video.addEventListener('playing',()=>{applyReelPlaybackRate(video,effectiveReelRateForVideo(video));trackReelWatch(video,state.reels[Number(card.dataset.reelCard)]);card.classList.remove('loading-video','needs-tap','failed');card.classList.add('is-playing')});video.addEventListener('error',()=>{card.classList.remove('loading-video','is-playing');card.classList.add('failed')});video.addEventListener('ended',()=>{const r=state.reels[Number(card.dataset.reelCard)];if(r)trackReelWatch(video,r,true);if(r)api('/api/reels/telemetry',{method:'POST',body:{device_id:state.device,events:[{share_id:r.share_id,media_id:r.media_id,watch_time_ms:Math.round(video.currentTime*1000),duration_ms:Math.round(video.duration*1000),completed:true}]}}).catch(()=>{});if(state.reelAutoScroll)advanceReel(video)})}}sync()},{root:feed,rootMargin:'0px',threshold:[0,.5,.75,1]});feed.querySelectorAll('[data-reel-card],#reels-sentinel').forEach(c=>state.reelObserver.observe(c));if(feed.dataset.reelScrollBound!=='1'){feed.dataset.reelScrollBound='1';feed.addEventListener('scroll',()=>{if(reelHoldSession)endReel2xHold(reelHoldSession.active);closeReelSpeedMenu();requestAnimationFrame(sync)},{passive:true})}const sentinel=$('#reels-sentinel');if(sentinel)state.reelObserver.observe(sentinel)}

  
  // ── PHASE 2 & 3: Story Viewer, EXIF Drawer, Map, Chunked Uploader ───────
  async function loadViewerMetadata(){
    const metaPanel=$('#viewer-metadata'), btn=$('[data-viewer-info]');
    if(!metaPanel)return;
    metaPanel.innerHTML='<div class="comment-loading">Loading metadata…</div>';
    const item=state.viewerItems[state.viewerIndex];
    if(!item)return;
    try{
      const p=item.path||item.relative_path||'';
      const params={path:p,relative_path:p,device_id:state.device};
      const sourceId=item.source_id||item.source_key||(item.shared?state.source:'');
      if(sourceId)params.source_id=sourceId;
      const res=await api(`/api/files/metadata?${qs(params)}`);
      const m=res.metadata||{};
      const formatBytes=nice(m.size);
      const captureTime=m.datetime_original||m.creation_time?when(m.datetime_original||m.creation_time):when(m.modified_time);
      const coords=(m.latitude&&m.longitude)?`${m.latitude.toFixed(4)}, ${m.longitude.toFixed(4)}`:null;
      metaPanel.innerHTML=`
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
          <h4 style="margin:0;font-size:15px;font-weight:700">Information</h4>
          <button type="button" data-close-viewer-metadata aria-label="Close details" style="border:0;background:var(--panel2);width:28px;height:28px;border-radius:50%;display:grid;place-items:center;cursor:pointer;color:var(--muted)">×</button>
        </div>
        <div class="metadata-group">
          <div class="metadata-title">File Details</div>
          <div class="metadata-row"><span class="metadata-label">Name</span><span class="metadata-val">${esc(m.filename||item.name)}</span></div>
          <div class="metadata-row"><span class="metadata-label">Size</span><span class="metadata-val">${formatBytes}</span></div>
          ${m.width&&m.height?`<div class="metadata-row"><span class="metadata-label">Dimensions</span><span class="metadata-val">${m.width} × ${m.height}${m.megapixels?` (${m.megapixels} MP)`:''}</span></div>`:''}
          ${m.duration?`<div class="metadata-row"><span class="metadata-label">Duration</span><span class="metadata-val">${formatMediaTime(m.duration)}</span></div>`:''}
          ${m.codec?`<div class="metadata-row"><span class="metadata-label">Codec</span><span class="metadata-val">${esc(m.codec.toUpperCase())}</span></div>`:''}
          <div class="metadata-row"><span class="metadata-label">Captured</span><span class="metadata-val">${captureTime}</span></div>
        </div>
        ${(m.make||m.model||m.f_number||m.exposure_time||m.iso||m.focal_length)?`
          <div class="metadata-group">
            <div class="metadata-title">Camera &amp; Exposure</div>
            ${m.make||m.model?`<div class="metadata-row"><span class="metadata-label">Camera</span><span class="metadata-val">${esc([m.make,m.model].filter(Boolean).join(' '))}</span></div>`:''}
            ${m.lens_model?`<div class="metadata-row"><span class="metadata-label">Lens</span><span class="metadata-val">${esc(m.lens_model)}</span></div>`:''}
            ${m.focal_length?`<div class="metadata-row"><span class="metadata-label">Focal Length</span><span class="metadata-val">${m.focal_length} mm</span></div>`:''}
            ${m.f_number?`<div class="metadata-row"><span class="metadata-label">Aperture</span><span class="metadata-val">ƒ/${m.f_number}</span></div>`:''}
            ${m.exposure_time?`<div class="metadata-row"><span class="metadata-label">Shutter Speed</span><span class="metadata-val">${m.exposure_time}</span></div>`:''}
            ${m.iso?`<div class="metadata-row"><span class="metadata-label">ISO</span><span class="metadata-val">${m.iso}</span></div>`:''}
          </div>
        `:''}
        ${coords?`
          <div class="metadata-group">
            <div class="metadata-title">Location</div>
            <div class="metadata-row"><span class="metadata-label">GPS</span><span class="metadata-val">${coords}</span></div>
            <a class="metadata-map-btn" href="https://www.openstreetmap.org/?mlat=${m.latitude}&mlon=${m.longitude}#map=16/${m.latitude}/${m.longitude}" target="_blank" rel="noopener">🗺️ Open in Map ↗</a>
          </div>
        `:''}
      `;
    }catch{
      metaPanel.innerHTML='<p class="muted" style="padding:16px 0;font-size:12px">Metadata unavailable for this file.</p>';
    }
  }

  async function toggleViewerMetadata(){
    const metaPanel=$('#viewer-metadata'), btn=$('[data-viewer-info]');
    if(!metaPanel)return;
    const isHidden=metaPanel.classList.toggle('hidden');
    btn?.classList.toggle('active',!isHidden);
    if(!isHidden)await loadViewerMetadata();
  }

  let storyElapsed=0, storyLastTick=0;
  function openStoryViewer(items){
    if(!items||!items.length){showToast('No memories available for story view');return}
    state.storyItems=items;state.storyIndex=0;
    const dialog=$('#story-viewer');
    if(!dialog)return;
    const pb=$('#story-progress-bar');
    pb.innerHTML=state.storyItems.map((_,i)=>`<div class="story-segment" data-story-seg="${i}"><div class="story-segment-fill"></div></div>`).join('');
    if(!dialog.open)dialog.showModal();
    renderStoryItem();
  }
  function renderStoryItem(){
    if(state.storyTimer)clearTimeout(state.storyTimer);
    if(state.storyProgressRaf)cancelAnimationFrame(state.storyProgressRaf);
    if(state.storyIndex<0||state.storyIndex>=state.storyItems.length){
      $('#story-viewer')?.close();
      return;
    }
    const it=state.storyItems[state.storyIndex];
    $$('.story-segment').forEach((seg,i)=>{
      seg.classList.toggle('completed',i<state.storyIndex);
      seg.classList.toggle('active',i===state.storyIndex);
      const fill=seg.querySelector('.story-segment-fill');
      if(fill)fill.style.width=i<state.storyIndex?'100%':'0%';
    });
    const dateLabel=it.modified_time||it.capture_time?when(it.modified_time||it.capture_time):'Memory';
    const yearsAgo=it.years_ago?`${it.years_ago} year${it.years_ago===1?'':'s'} ago`:(it.year?`${it.year}`:'Past Memory');
    $('#story-year-badge').textContent=yearsAgo;
    $('#story-date').textContent=dateLabel;
    const container=$('#story-media-container'), video=isVideo(it), src=previewUrl(it);
    const muteBtn=$('[data-story-mute]');
    if(muteBtn){
      muteBtn.classList.toggle('hidden',!video);
      muteBtn.textContent=state.storyMuted?'🔇':'🔊';
    }
    const storySpeedPicker=$('[data-video-speed-picker="story"]');
    if(storySpeedPicker){
      storySpeedPicker.classList.toggle('hidden',!video);
      closeVideoSpeedMenus();
      if(video)syncVideoSpeedControls(state.videoPlaybackRate);
    }
    $('#story-paused-pill')?.classList.add('hidden');
    container.innerHTML=video?`<video autoplay playsinline ${state.storyMuted?'muted':''} src="${esc(src)}"></video>`:`<img src="${esc(src)}" alt="${esc(itemName(it))}">`;
    const mediaEl=container.querySelector('video, img');
    mediaEl?.addEventListener('error',()=>{
      showToast('Memory preview unavailable');
      setTimeout(()=>advanceStory(1), 800);
    },{once:true});
    const durationMs=5000;
    storyElapsed=0;
    storyLastTick=performance.now();
    state.storyPaused=false;
    const activeFill=$(`.story-segment[data-story-seg="${state.storyIndex}"] .story-segment-fill`);
    function updateProgress(now){
      const dt=Math.max(0,now-storyLastTick);
      storyLastTick=now;
      if(!state.storyPaused){
        storyElapsed+=dt;
        const pct=Math.min(100,(storyElapsed/durationMs)*100);
        if(activeFill)activeFill.style.width=`${pct}%`;
        if(storyElapsed>=durationMs){
          advanceStory(1);
          return;
        }
      }
      state.storyProgressRaf=requestAnimationFrame(updateProgress);
    }
    if(video){
      const vid=container.querySelector('video');
      bindNormalVideoSpeed(vid);
      vid?.addEventListener('timeupdate',()=>{
        if(vid.duration&&activeFill){
          activeFill.style.width=`${(vid.currentTime/vid.duration)*100}%`;
        }
      });
      vid?.addEventListener('ended',()=>advanceStory(1));
    }else{
      state.storyProgressRaf=requestAnimationFrame(updateProgress);
    }
  }
  function advanceStory(delta){
    state.storyIndex+=delta;
    renderStoryItem();
  }

  let activePlacesMap=null, activePlaceMarkers=new Map();
  const placePopupMarkup=p=>`<div style="font-family:sans-serif;color:#1e293b;padding:4px"><b>${esc(placeLabel(p))}</b><br><span style="font-size:12px;color:#64748b">${Number(p.count||p.media_count||0)} memories</span><br><button style="margin-top:6px;padding:4px 8px;border:0;background:#2563eb;color:#fff;border-radius:6px;font-size:11px;cursor:pointer" data-place="${esc(p.cluster_key||p.id||'')}">View memories →</button></div>`;
  function showPlacesMapEmpty(message){const container=$('.places-map-container'),map=$('#places-map');if(activePlacesMap){try{activePlacesMap.remove()}catch{}activePlacesMap=null;activePlaceMarkers.clear()}if(container)container.classList.add('is-empty');$('#places-map-status')?.remove();if(map)map.innerHTML=`<div class="empty places-map-empty">${esc(message)}</div>`}
  function initPlacesMap(places){
    const el=$('#places-map');
    if(!el)return;
    if(!window.L){
      showPlacesMapEmpty('Interactive map requires an internet connection for map tiles.');
      return;
    }
    if(activePlacesMap){
      try{activePlacesMap.remove()}catch{}
      activePlacesMap=null;
    }
    activePlaceMarkers=new Map();
    try{
      const map=L.map(el,{scrollWheelZoom:false}).setView([20,0],2);
      activePlacesMap=map;
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:18,attribution:'© OpenStreetMap'}).addTo(map);
      const coords=[];
      (places||[]).forEach(p=>{
        const lat=Number(p.cap_lat||p.lat), lon=Number(p.cap_lon||p.lon);
        if(Number.isFinite(lat)&&Number.isFinite(lon)&&(lat!==0||lon!==0)){
          const marker=L.circleMarker([lat,lon],{radius:Math.min(22,Math.max(9,Math.log2(Number(p.count||p.media_count||2))*4)),fillColor:'#3b82f6',color:'#ffffff',weight:2,opacity:1,fillOpacity:0.85}).addTo(map);
          marker.bindPopup(placePopupMarkup(p));
          activePlaceMarkers.set(p.cluster_key||p.id,marker);
          coords.push([lat,lon]);
        }
      });
      if(coords.length)map.fitBounds(coords,{padding:[40,40],maxZoom:11});
    }catch{}
  }

  async function openDirectPostModal(){
    if(!state.device){showToast('Please select or pair a device first');return}
    const dialog=$('#direct-post-dialog'), body=$('#direct-post-body');
    if(!dialog||!body)return;
    body.innerHTML='<div class="comment-loading">Loading paired devices…</div>';
    if(!dialog.open)dialog.showModal();
    try{
      const res=await api(`/api/share/devices?${dqs({})}`);
      const peers=res.devices||[];
      body.innerHTML=`
        <form class="direct-post-form" data-direct-post-form>
          <label class="repost-label">Post caption / story</label>
          <textarea name="caption" maxlength="2000" rows="3" placeholder="What's on your mind? Add a caption for your shared moment…" required></textarea>
          <label class="repost-label">Attach Photos or Videos</label>
          <div class="direct-post-pickers">
            <label class="button subtle">📁 Choose files<input type="file" multiple accept="image/*,video/*" hidden id="direct-post-file-input"></label>
          </div>
          <div id="direct-post-preview" class="direct-post-files hidden"></div>
          <label class="repost-label">Recipients</label>
          <div class="repost-recipient-list">
            ${peers.map(d=>`
              <label class="repost-recipient">
                <input type="checkbox" name="target_device_ids" value="${esc(d.device_id)}" checked>
                <span class="avatar">${esc((d.display_name||d.device_name||'D').slice(0,1).toUpperCase())}</span>
                <span><b>${esc(d.display_name||d.device_name||'Device')}</b><small>${esc(d.device_name||'Connected device')}</small></span>
                <i></i>
              </label>
            `).join('')}
          </div>
          <button class="button primary repost-submit" type="submit">Publish to Feed</button>
        </form>
      `;
      let localFiles=[];
      let localUrls=[];
      const clearPreviewUrls=()=>{localUrls.forEach(u=>URL.revokeObjectURL(u));localUrls=[]};
      const renderDirectPostChips=()=>{
        clearPreviewUrls();
        if(!localFiles.length){prev.classList.add('hidden');prev.innerHTML='';return}
        prev.classList.remove('hidden');
        prev.innerHTML=localFiles.map((f,idx)=>{
          const u=URL.createObjectURL(f);
          localUrls.push(u);
          const isVid=f.type?.startsWith('video/')||/\.(mp4|mov|m4v|webm|avi|mkv|3gp)$/i.test(f.name);
          const extBadge=(f.name.split('.').pop()||'IMG').toUpperCase().slice(0,5);
          const media=isVid?`<video src="${u}" muted playsinline preload="metadata"></video>`:`<img src="${u}" alt="${esc(f.name)}" data-ext="${esc(extBadge)}" onerror="const badge=document.createElement('span');badge.className='muted';badge.style.cssText='display:grid;place-items:center;width:100%;height:100%;font-size:11px;font-weight:700';badge.textContent=this.dataset.ext||'IMG';this.replaceWith(badge)">`;
          return `<div class="direct-post-chip">${media}<button type="button" data-remove-post-chip="${idx}" aria-label="Remove ${esc(f.name)}">×</button></div>`;
        }).join('');
      };
      dialog.addEventListener('close',clearPreviewUrls,{once:true});
      const input=$('#direct-post-file-input'), prev=$('#direct-post-preview');
      input?.addEventListener('change',()=>{
        localFiles=[...input.files];
        renderDirectPostChips();
      });
      body.addEventListener('click',e=>{
        const rm=e.target.closest('[data-remove-post-chip]');
        if(rm){
          const idx=Number(rm.dataset.removePostChip);
          localFiles.splice(idx,1);
          renderDirectPostChips();
        }
      });
      const form=body.querySelector('[data-direct-post-form]');
      form?.addEventListener('submit',async e=>{
        e.preventDefault();
        const targets=[...form.querySelectorAll('[name="target_device_ids"]:checked')].map(x=>x.value);
        if(!targets.length){showToast('Select at least one recipient');return}
        const caption=form.querySelector('[name="caption"]').value.trim();
        const submitBtn=form.querySelector('[type="submit"]');
        submitBtn.disabled=true;
        submitBtn.textContent='Publishing…';
        try{
          const items=[];
          for(const f of localFiles){
            const path=`shared_posts/${Date.now()}_${f.name.replace(/\\/g,'/')}`;
            const modified=Math.floor((f.lastModified||Date.now())/1000);
            const query=qs({relative_path:path,modified_time:modified,size:f.size,device_id:state.device});
            await api(`/upload/raw?${query}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:f});
            items.push({relative_path:path,size:f.size,modified_time:modified,source_type:'phone',source_key:state.device});
          }
          await api('/api/share/create',{
            method:'POST',
            body:{shared_by_device_id:state.device,target_device_ids:targets,caption,items}
          });
          dialog.close();
          showToast('Moment published to feed!');
          if(state.page==='feed')await feedPage();
        }catch(err){
          submitBtn.disabled=false;
          submitBtn.textContent='Publish to Feed';
          fail(err);
        }
      });
    }catch(err){
      body.innerHTML=`<p class="error">${esc(err.message)}</p>`;
    }
  }

  async function downloadSelectedZip(){
    const selected=[...state.selectedFiles];
    $$('[data-select-path]:checked').forEach(box=>{
      const file={path:box.dataset.selectPath,source_type:box.dataset.sourceType||'phone',source_key:box.dataset.sourceKey||state.device};
      if(!selected.some(x=>x.path===file.path))selected.push(file);
    });
    if(!selected.length){showToast('Select at least one file first');return}
    if(selected.length>500){showToast('ZIP downloads support up to 500 files at a time');return}
    showToast(`Preparing ZIP download for ${selected.length} files…`);
    try{
      const paths=selected.map(x=>x.path);
      const isShared=selected[0]?.source_type==='shared';
      const res=await api('/api/files/download-zip',{
        method:'POST',
        body:{paths,device_id:state.device,source_id:isShared?(selected[0].source_key||state.source):undefined,filename:`backup_export_${new Date().toISOString().slice(0,10)}.zip`}
      });
      const blob=await res.blob();
      const url=URL.createObjectURL(blob);
      const a=document.createElement('a');
      a.href=url;
      a.download=`backup_export_${new Date().toISOString().slice(0,10)}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      showToast('ZIP downloaded successfully');
    }catch(err){
      fail(err);
    }
  }

  function initGlobalDropzone(){
    const dropzone=$('#global-dropzone');
    if(!dropzone||dropzone.dataset.bound==='1')return;
    dropzone.dataset.bound='1';
    let dragCount=0;
    window.addEventListener('dragenter',e=>{
      if(state.webAccountDevice)return;
      if(e.dataTransfer?.types?.includes('Files')){
        dragCount++;
        dropzone?.classList.remove('hidden');
      }
    });
    window.addEventListener('dragleave',()=>{
      dragCount--;
      if(dragCount<=0){dragCount=0;dropzone?.classList.add('hidden');}
    });
    window.addEventListener('dragover',e=>e.preventDefault());
    window.addEventListener('drop',e=>{
      e.preventDefault();
      dragCount=0;
      dropzone?.classList.add('hidden');
      if(state.webAccountDevice)return;
      if(e.dataTransfer?.files?.length){
        startChunkedUpload([...e.dataTransfer.files]);
      }
    });
  }

  function uploadWithProgress(url, blob, onProgress){
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open('POST',url,true);
      if(state.key)xhr.setRequestHeader('Authorization',`Bearer ${state.key}`);
      xhr.setRequestHeader('Content-Type','application/octet-stream');
      xhr.upload.onprogress=evt=>{
        if(evt.lengthComputable&&onProgress)onProgress(evt.loaded,evt.total);
      };
      xhr.onload=()=>{
        if(xhr.status>=200&&xhr.status<300){
          try{resolve(JSON.parse(xhr.responseText||'{}'))}catch{resolve({})}
        }else{
          let msg=`Upload failed (${xhr.status})`;
          try{const j=JSON.parse(xhr.responseText);msg=j.detail||j.message||msg}catch{}
          const err=new Error(msg);err.status=xhr.status;err.keepSession=xhr.status===401&&!!state.webAccountDevice;reject(err);
        }
      };
      xhr.onerror=()=>reject(new Error('Network error during upload'));
      xhr.onabort=()=>reject(new Error('Upload cancelled'));
      xhr.send(blob);
    });
  }

  async function startChunkedUpload(files){
    if(!files.length||state.uploadBusy)return;
    if(state.webAccountDevice){showToast('Browser uploads require signing in with the server API key');return}
    if(!state.device){showToast('Please select or pair a device first');return}
    state.uploadBusy=true;
    state.uploadCancelled=false;
    const dock=$('#upload-dock');
    dock?.classList.remove('hidden');
    const countSpan=$('#upload-dock-count'), bar=$('#upload-dock-bar'), details=$('#upload-dock-details');
    const inlineList=$('#upload-list');
    const totalFiles=files.length;
    const totalBytes=files.reduce((s,f)=>s+Number(f.size||0),0)||1;
    let completedBytes=0;
    const fileItems=files.map(f=>({file:f,path:(f.webkitRelativePath||f.name).replace(/\\/g,'/'),modified:Math.floor((f.lastModified||Date.now())/1000),size:Number(f.size||0)}));

    // Pre-flight differential check so already-current files skip instantly
    let presentSet=new Set();
    try{
      if(countSpan)countSpan.textContent=`Checking ${totalFiles} file(s)…`;
      for(let i=0;i<fileItems.length;i+=200){
        const batch=fileItems.slice(i,i+200).map(x=>({relative_path:x.path,modified_time:x.modified,size:x.size}));
        const chk=await api('/files/check',{method:'POST',body:{device_id:state.device,files:batch}});
        (chk.present||[]).forEach(p=>presentSet.add(p));
      }
    }catch{}

    if(details){
      details.innerHTML=fileItems.map((it,idx)=>`<div class="upload-dock-row"><span class="upload-dock-fname" title="${esc(it.path)}">${esc(it.file.name)}</span><span class="upload-dock-status" data-fidx="${idx}">Queued</span></div>`).join('');
    }
    if(inlineList){
      inlineList.innerHTML=`<div class="panel"><b>Backing up ${totalFiles} item${totalFiles===1?'':'s'}…</b><div class="progress"><i id="upload-progress"></i></div><p id="upload-status" class="days" style="margin:9px 0 0">Preparing upload…</p></div>`;
    }

    let uploaded=0, skipped=0, errors=0;
    const updateOverall=(currentLoaded=0)=>{
      const pct=Math.min(100,Math.round(((completedBytes+currentLoaded)/totalBytes)*100));
      if(bar)bar.style.width=`${pct}%`;
      const ip=$('#upload-progress');if(ip)ip.style.width=`${pct}%`;
    };

    for(let i=0;i<fileItems.length;i++){
      if(state.uploadCancelled)break;
      const it=fileItems[i], f=it.file;
      const stEl=details?.querySelector(`[data-fidx="${i}"]`);
      if(presentSet.has(it.path)){
        skipped++;
        completedBytes+=it.size;
        updateOverall(0);
        if(stEl){stEl.textContent='Already backed up';stEl.style.color='var(--muted)'}
        continue;
      }
      if(countSpan)countSpan.textContent=`Uploading ${i+1} of ${totalFiles} · ${f.name}`;
      const ist=$('#upload-status');if(ist)ist.textContent=`${i+1} of ${totalFiles} · ${it.path}`;
      if(stEl)stEl.textContent='Uploading…';
      try{
        if(it.size>=8*1024*1024){
          await uploadLargeFile(f,it.path,it.modified,(loaded)=>{
            updateOverall(loaded);
            if(stEl)stEl.textContent=`${Math.round((loaded/Math.max(1,it.size))*100)}%`;
          });
        }else{
          const query=qs({relative_path:it.path,modified_time:it.modified,size:it.size,device_id:state.device});
          const res=await uploadWithProgress(`/upload/raw?${query}`,f,(loaded)=>updateOverall(loaded));
          if(res?.skipped)skipped++;else uploaded++;
          if(res?.skipped&&stEl){stEl.textContent='Already current';stEl.style.color='var(--muted)';completedBytes+=it.size;continue}
        }
        if(it.size>=8*1024*1024)uploaded++;
        completedBytes+=it.size;
        updateOverall(0);
        if(stEl){stEl.textContent='Done';stEl.style.color='var(--good)';}
      }catch(err){
        errors++;
        completedBytes+=it.size;
        updateOverall(0);
        if(stEl){stEl.textContent='Failed';stEl.style.color='var(--danger)';}
        if(err.status===401)err.keepSession=true;
        fail(err);
      }
    }
    state.uploadBusy=false;
    if(bar)bar.style.width='100%';
    const summaryText=state.uploadCancelled?'Upload cancelled':`Completed · ${uploaded} backed up · ${skipped} skipped${errors?` · ${errors} failed`:''}`;
    if(countSpan)countSpan.textContent=summaryText;
    const ist=$('#upload-status');if(ist)ist.textContent=summaryText;
    setTimeout(()=>{if(!state.uploadBusy)dock?.classList.add('hidden')},5000);
    if(!state.uploadCancelled)showToast(`${uploaded} backed up${skipped?`, ${skipped} skipped`:''}`);
    if(state.page==='library')libraryPage().catch(()=>{});
  }

  async function uploadLargeFile(file,path,modified=Math.floor((file.lastModified||Date.now())/1000),onBytes){
    const CHUNK_SIZE=8*1024*1024;
    const totalChunks=Math.ceil(file.size/CHUNK_SIZE);
    const safeTag=path.replace(/[^A-Za-z0-9_-]/g,'').slice(-20)||'file';
    const uploadId=`web_${safeTag}_${file.size}_${modified}`.slice(0,96);
    let existing=new Set();
    try{
      const statusRes=await api(`/upload/chunk/${encodeURIComponent(uploadId)}?${qs({total_chunks:totalChunks,device_id:state.device})}`);
      (statusRes.received_chunks||statusRes.uploaded_chunks||[]).forEach(n=>existing.add(Number(n)));
    }catch{}
    let uploadedBytes=0;
    for(let idx=0;idx<totalChunks;idx++){
      if(state.uploadCancelled)break;
      const start=idx*CHUNK_SIZE, end=Math.min(file.size,start+CHUNK_SIZE);
      if(existing.has(idx)){
        uploadedBytes+=(end-start);
        onBytes?.(uploadedBytes);
        continue;
      }
      const chunk=file.slice(start,end);
      const query=qs({upload_id:uploadId,chunk_index:idx,total_chunks:totalChunks,device_id:state.device});
      await uploadWithProgress(`/upload/chunk?${query}`,chunk,(loaded)=>onBytes?.(uploadedBytes+loaded));
      uploadedBytes+=(end-start);
      onBytes?.(uploadedBytes);
    }
    if(!state.uploadCancelled){
      await api('/upload/complete',{
        method:'POST',
        body:{
          upload_id: uploadId,
          relative_path: path,
          total_chunks: totalChunks,
          modified_time: modified,
          size: file.size,
          device_id: state.device
        }
      });
    }
  }

  const libraryCacheKey = (path, missingOnly=state.libraryMissingOnly) => `${missingOnly?'missing:':''}${path||''}`;

  async function libraryPage(){
    const seq=++state.libraryLoadSeq;
    state.source='';
    const missingFlag=state.libraryMissingOnly?1:undefined;
    const requests=[
      api(`/api/files/browse?${dqs({prefix:state.prefix,missing_only:missingFlag})}`),
      api(`/api/shared/list?${dqs({})}`)
    ];
    if(state.libraryMissingOnly&&!state.librarySearchQuery){
      requests.push(api(`/api/files/list?${dqs({prefix:state.prefix,missing_only:1})}`));
    }
    const [browse,shared,missingList]=await Promise.all(requests);
    if(seq!==state.libraryLoadSeq||state.page!=='library'||state.source)return;
    state.shared=shared.sources||[];
    state.libraryBrowseCache.set(libraryCacheKey(state.prefix),browse);
    await ensureFolderTreePath(state.prefix);
    if(seq!==state.libraryLoadSeq||state.page!=='library'||state.source)return;
    state.libraryFiles=state.librarySearchQuery
      ? await searchLibraryFiles(state.librarySearchQuery,'')
      : (state.libraryMissingOnly?(missingList?.files||[]):(browse.files||[]));
    if(seq!==state.libraryLoadSeq||state.page!=='library'||state.source)return;
    state.libraryFileLimit=72;
    if(state.libraryMissingOnly)state.libraryTreeOpen=true;
    const trail=state.prefix?state.prefix.split('/').filter(Boolean):[];
    const breadcrumbs=`<div class="breadcrumbs"><button data-prefix="">Phone backup</button>${trail.map((p,i)=>`<span>›</span><button data-prefix="${esc(trail.slice(0,i+1).join('/'))}">${esc(p)}</button>`).join('')}</div>`;
    const rootBrowse=state.libraryBrowseCache.get(libraryCacheKey(''));
    const tree=renderFolderTree('',rootBrowse?.folders||[]);
    const missingFolderCount=(browse.folders||[]).length;
    const missingBanner=state.libraryMissingOnly?`<div class="missing-disk-banner"><div class="missing-disk-banner-copy"><strong>Not on disk</strong><span>${state.libraryFiles.length?`${state.libraryFiles.length.toLocaleString()} database ${state.libraryFiles.length===1?'entry':'entries'}${missingFolderCount?` across ${missingFolderCount} ${missingFolderCount===1?'folder':'folders'}`:''} missing from disk${state.prefix?` in ${esc(state.prefix)}`:''}.`:`All backed up files${state.prefix?` in ${esc(state.prefix)}`:''} are present on disk.`}</span></div><div class="missing-disk-banner-actions">${state.libraryFiles.length&&!state.selecting?'<button type="button" class="button subtle" data-action="select-all-missing">Select all missing</button>':''}<button type="button" class="button subtle" data-action="toggle-missing-disk">Show all files</button></div></div>`:'';
    const viewControls=`<div class="library-view-controls"><select id="library-sort" aria-label="Sort files"><option value="date-desc" ${state.librarySort==='date-desc'?'selected':''}>Newest first</option><option value="date-asc" ${state.librarySort==='date-asc'?'selected':''}>Oldest first</option><option value="name-asc" ${state.librarySort==='name-asc'?'selected':''}>Name A–Z</option><option value="size-desc" ${state.librarySort==='size-desc'?'selected':''}>Largest first</option></select><select id="library-view" aria-label="View density"><option value="grid" ${state.libraryView==='grid'?'selected':''}>Grid</option><option value="compact" ${state.libraryView==='compact'?'selected':''}>Compact</option><option value="list" ${state.libraryView==='list'?'selected':''}>List</option></select></div>`;
    content.innerHTML=`${heading('Your library','Browse, find, preview, and share your backed up files.')}<div class="source-tabs"><button class="pill active" data-libtab="phone">Phone backup</button>${state.shared.map(s=>`<button class="pill" data-source="${esc(s.id)}">${esc(s.label||'Shared folder')}</button>`).join('')}<button class="pill drive-add-source" type="button" data-open-drive-folder>＋ Google Drive</button></div><div class="toolbar library-toolbar"><form class="library-search" data-library-search-form role="search"><label class="sr-only" for="file-search">Search your backup</label><input id="file-search" type="search" value="${esc(state.librarySearchQuery)}" placeholder="Search your backup"><button class="button" type="submit">Search</button>${state.librarySearchQuery?'<button class="button subtle" type="button" data-action="clear-search">Clear</button>':''}</form><button class="button ${state.selecting?'primary':''}" data-action="toggle-select">${state.selecting?'Done':'Select'}</button>${state.selecting?'<button class="button subtle" type="button" data-action="select-all-visible">Select all</button>':''}<div data-selection-actions>${selectionActionsMarkup()}</div></div><div class="toolbar library-filters-bar" style="justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px"><div class="library-filter-group"><div class="category-filters" style="margin-bottom:0">${[['all','All files'],['photos','Photos'],['videos','Videos'],['docs','Documents']].map(([id,l])=>`<button class="category-pill ${state.libraryCategory===id?'active':''}" data-category="${id}">${l}</button>`).join('')}</div><button type="button" class="missing-disk-pill ${state.libraryMissingOnly?'active':''}" data-action="toggle-missing-disk" aria-pressed="${state.libraryMissingOnly}" title="Show only files and folders in the database that are missing from disk"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="btn-svg"><path d="M12 9v4m0 4h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/></svg><span>Not on disk</span></button></div>${viewControls}</div><div class="library-layout">${libraryTreeMarkup('Phone backup','',tree)}<section class="library-content">${breadcrumbs}${missingBanner}<div id="library-list">${renderLibraryFiles()}</div></section></div>`;
    $$('[data-select-path]').forEach(box=>box.checked=state.selectedFiles.some(x=>x.path===box.dataset.selectPath&&x.source_type===(box.dataset.sourceType||'phone')&&x.source_key===(box.dataset.sourceKey||state.device)));syncFolderSelectionCheckboxes();
  }
  function libraryTreeMarkup(rootLabel,source,tree){
    const current=state.prefix.split('/').filter(Boolean).at(-1)||rootLabel;
    const selectRoot=state.selecting?`<input type="checkbox" class="folder-select" data-select-folder="" data-source-id="${esc(source)}" aria-label="Select all files in ${esc(rootLabel)}">`:'';
    const rootButton=source?`data-shared-prefix=""`:`data-prefix=""`;
    return `<aside class="library-tree ${state.libraryTreeOpen?'is-open':''}"><div class="library-tree-head"><span class="library-tree-kicker">FOLDERS</span><button class="library-tree-toggle" type="button" data-library-tree-toggle aria-expanded="${state.libraryTreeOpen}"><span>Browse folders</span><b>${esc(current)}</b><span class="library-tree-chevron" aria-hidden="true">⌄</span></button></div><div class="library-tree-body"><div class="tree-row tree-root-row">${selectRoot}<button class="tree-root ${!state.prefix?'selected':''}" ${rootButton}>▣ <span>${esc(rootLabel)}</span></button></div>${tree}</div></aside>`;
  }
  document.addEventListener('click',e=>{const action=e.target.closest('[data-action="toggle-select"]'),sourceTab=e.target.closest('.source-tabs [data-source],.source-tabs [data-libtab]');if(action&&!state.selecting){state.libraryTreeOpen=true;state.selectedFolders.clear();state.excludedFolders.clear()}if((action&&state.selecting)||sourceTab){state.selectedFolders.clear();state.excludedFolders.clear()}if(sourceTab)state.libraryTreeOpen=true},true);
  document.addEventListener('click',async e=>{if(!e.target.closest('[data-library-tree-toggle]'))return;state.libraryTreeOpen=state.selecting?true:!state.libraryTreeOpen;if(state.source)await showShared(state.source,state.prefix).catch(fail);else await libraryPage().catch(fail)});
  async function searchLibraryFiles(query,source=''){const q=String(query||'').trim();if(!q)return [];const path=source?`/api/shared/${encodeURIComponent(source)}/search?${dqs({q,device_id:state.device})}`:`/api/files/search?${dqs({q,device_id:state.device,limit:500,missing_only:state.libraryMissingOnly?1:undefined})}`;const result=await api(path);return result.files||[]}
  const folderSelectionKey=(path,source=state.source)=>`${source?'shared':'phone'}|${source||state.device}|${path}`;
  function folderKeyContains(parentKey,childKey){const split=key=>{const first=key.indexOf('|'),second=key.indexOf('|',first+1);return {scope:key.slice(0,second),path:key.slice(second+1)}};const parent=split(parentKey),child=split(childKey);return parent.scope===child.scope&&(!parent.path||child.path===parent.path||child.path.startsWith(`${parent.path}/`))}
  function folderSelectionChecked(path,source){const candidate=folderSelectionKey(path,source);let best=-1,checked=false;for(const [rules,value] of [[state.selectedFolders,true],[state.excludedFolders,false]])for(const rule of rules)if(folderKeyContains(rule,candidate)){const length=rule.slice(rule.indexOf('|',rule.indexOf('|')+1)+1).length;if(length>best){best=length;checked=value}}return checked}
  function folderSelectionPartial(path,source){const candidate=folderSelectionKey(path,source),checked=folderSelectionChecked(path,source);const hasPositive=[...state.selectedFolders].some(rule=>rule!==candidate&&folderKeyContains(candidate,rule)),hasNegative=[...state.excludedFolders].some(rule=>rule!==candidate&&folderKeyContains(candidate,rule));const sourceType=source?'shared':'phone',sourceKey=source||state.device,hasSelectedFiles=state.selectedFiles.some(file=>file.source_type===sourceType&&file.source_key===sourceKey&&(path===''||file.path===path||file.path.startsWith(`${path}/`)));return checked?hasNegative:hasPositive||hasSelectedFiles}
  function syncFolderSelectionCheckboxes(){for(const box of $$('[data-select-folder]')){const path=box.dataset.selectFolder||'',source=box.dataset.sourceId||'';box.checked=folderSelectionChecked(path,source);box.indeterminate=folderSelectionPartial(path,source)}}
  async function ensureFolderTreePath(prefix,source=''){
    const parts=String(prefix||'').split('/').filter(Boolean);let parent='';
    for(let index=0;index<=parts.length;index++){
      const key=source?`${source}|${parent}`:libraryCacheKey(parent),cache=source?state.sharedBrowseCache:state.libraryBrowseCache;
      if(!cache.has(key)){const result=source?await api(`/api/shared/${encodeURIComponent(source)}/browse?${dqs({prefix:parent})}`):await api(`/api/files/browse?${dqs({prefix:parent,missing_only:state.libraryMissingOnly?1:undefined})}`);cache.set(key,result)}
      if(index===parts.length)break;
      parent=[parent,parts[index]].filter(Boolean).join('/');if(source)state.sharedExpanded.add(`${source}|${parent}`);else state.libraryExpanded.add(parent);
    }
  }
  function selectionActionsMarkup(){
    if(!state.selecting||!state.selectedFiles.length)return '';
    const hasVideos=state.selectedFiles.some(f=>/\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(f.path));
    const phoneOnly=!state.source;
    const busy=state.libraryActionBusy?'disabled':'';
    return `<div class="selection-pill-dock"><span class="selection-count">${state.selectedFiles.length} selected</span><button class="button primary" data-action="create-share" ${busy}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="btn-svg"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M16 6l-4-4-4 4M12 2v13"/></svg> Share</button><button class="button" data-action="download-selected-zip" ${busy}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="btn-svg"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg> Download ZIP</button>${hasVideos?`<button class="button" data-action="open-selected-reels" ${busy}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="btn-svg"><polygon points="5 3 19 12 5 21 5 3"/></svg> Open in Reels</button>`:''}${phoneOnly?`<button class="button" data-action="remove-selected-files" title="Remove selected items from Phone backup list (database only, keeps disk files)" ${busy}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="btn-svg"><path d="M18 6 6 18M6 6l12 12"/></svg> Remove</button><button class="button danger" data-action="delete-selected-files" title="Delete selected files from both disk and database" ${busy}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="btn-svg"><path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14M10 11v6m4-6v6"/></svg> Delete from disk</button>`:''}</div>`;
  }
  function refreshSelectionActions(){let host=$('[data-selection-actions]');if(!host){const toolbar=$('.library-toolbar');if(!toolbar)return;toolbar.querySelectorAll('[data-action="create-share"],[data-action="download-selected-zip"],[data-action="remove-selected-files"],[data-action="delete-selected-files"]').forEach(button=>button.remove());host=document.createElement('div');host.dataset.selectionActions='';toolbar.append(host)}host.innerHTML=selectionActionsMarkup()}
  async function collectFolderFiles(path,source=''){
    const sourceType=source?'shared':'phone',sourceKey=source||state.device;
    const url=source
      ? `/api/shared/${encodeURIComponent(source)}/files?${dqs({prefix:path})}`
      : `/api/files/list?${dqs({prefix:path,missing_only:state.libraryMissingOnly?1:undefined})}`;
    const result=await api(url);
    return (result.files||[]).map(file=>{
      const filePath=file.relative_path||file.path||file.file_path;
      return {path:filePath,source_type:sourceType,source_key:file.source_id||sourceKey,size:Number(file.size||0),modified_time:Number(file.modified_time||0),is_video:!!file.is_video||/\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(filePath||'')};
    }).filter(file=>file.path);
  }
  async function manageSelectedPhoneFiles(deleteDisk=false){
    if(state.source||state.libraryActionBusy)return;
    const selected=[...state.selectedFiles].filter(x=>(x.source_type||'phone')==='phone'&&(x.source_key||state.device)===state.device);
    $$('[data-select-path]:checked').forEach(box=>{
      if((box.dataset.sourceType||'phone')!=='phone')return;
      const path=box.dataset.selectPath;
      if(path&&!selected.some(x=>x.path===path))selected.push({path,source_type:'phone',source_key:box.dataset.sourceKey||state.device,size:Number(box.dataset.size||0),modified_time:Number(box.dataset.modified||0)});
    });
    const paths=[...new Set(selected.map(x=>x.path).filter(Boolean))];
    if(!paths.length){showToast('Select at least one file or folder first');return}
    const noun=paths.length===1?'item':'items';
    const message=deleteDisk
      ? `Permanently delete ${paths.length.toLocaleString()} selected ${noun} from BOTH the server disk and database?\n\nThis cannot be undone.`
      : `Remove ${paths.length.toLocaleString()} selected ${noun} from the Phone backup list (database only)?\n\nActual files on disk will NOT be deleted, and they will reappear if uploaded again.`;
    if(!confirm(message))return;
    state.libraryActionBusy=true;
    refreshSelectionActions();
    try{
      const endpoint=deleteDisk?'/api/files/delete':'/api/files/remove';
      const res=await api(endpoint,{method:'POST',body:{device_id:state.device,paths,missing_only:!!state.libraryMissingOnly}});
      const dev=device();
      if(dev&&res.device_total_files!==undefined){dev.files_backed_up=res.device_total_files;dev.total_files=res.device_total_files}
      if(dev&&res.device_total_size!==undefined){dev.total_bytes=res.device_total_size;dev.total_size=res.device_total_size}
      state.selectedFiles=[];state.selectedFolders.clear();state.excludedFolders.clear();state.lastSelectedIndex=-1;state.selecting=false;
      state.libraryBrowseCache.clear();
      if(deleteDisk){
        const failedCount=(res.failed_disk_paths||[]).length;
        showToast(failedCount
          ? `Deleted ${res.deleted_from_disk||0} from disk, removed ${res.removed_from_db||0} from list (${failedCount} failed)`
          : `Deleted ${res.deleted_from_disk||0} file${res.deleted_from_disk===1?'':'s'} from disk and removed ${res.removed_from_db||0} from list`);
      }else{
        showToast(`Removed ${res.removed_from_db||0} item${res.removed_from_db===1?'':'s'} from Phone backup`);
      }
      await libraryPage();
    }catch(err){
      fail(err);
    }finally{
      state.libraryActionBusy=false;
      refreshSelectionActions();
    }
  }
  document.addEventListener('change',async e=>{
    const box=e.target.closest('[data-select-folder]');if(!box)return;
    e.stopImmediatePropagation();const path=box.dataset.selectFolder||'',source=box.dataset.sourceId||'',key=folderSelectionKey(path,source),requested=box.checked;
    const selectedBefore=new Set(state.selectedFolders),excludedBefore=new Set(state.excludedFolders),filesBefore=state.selectedFiles.slice(),treeScroll=$('.library-tree-body')?.scrollTop||0;box.disabled=true;
    try{
      if(requested){
        state.selectedFolders.add(key);for(const rule of [...state.excludedFolders])if(folderKeyContains(key,rule))state.excludedFolders.delete(rule);
        await ensureFolderTreePath(path,source);
        const found=await collectFolderFiles(path,source),identities=new Set(state.selectedFiles.map(file=>`${file.source_type}|${file.source_key}|${file.path}`));
        for(const item of found){const identity=`${item.source_type}|${item.source_key}|${item.path}`;if(!identities.has(identity)){state.selectedFiles.push(item);identities.add(identity)}}
      }else{
        const inherited=[...state.selectedFolders].some(rule=>rule!==key&&folderKeyContains(rule,key)&&folderSelectionChecked(path,source));
        for(const rule of [...state.selectedFolders])if(folderKeyContains(key,rule))state.selectedFolders.delete(rule);
        for(const rule of [...state.excludedFolders])if(folderKeyContains(key,rule))state.excludedFolders.delete(rule);
        if(inherited)state.excludedFolders.add(key);
        const sourceType=source?'shared':'phone',sourceKey=source||state.device;
        state.selectedFiles=state.selectedFiles.filter(file=>!(file.source_type===sourceType&&file.source_key===sourceKey&&(path===''||file.path===path||file.path.startsWith(`${path}/`))));
      }
      state.libraryTreeOpen=true;if(source)await showShared(source,state.prefix).catch(fail);else await libraryPage().catch(fail);
      const tree=$('.library-tree-body');if(tree)tree.scrollTop=treeScroll;
      refreshSelectionActions();
    }catch(err){state.selectedFolders=selectedBefore;state.excludedFolders=excludedBefore;state.selectedFiles=filesBefore;box.checked=!requested;box.disabled=false;fail(err)}
  },true);
  function renderFolderTree(prefix,folders,visited=new Set(),depth=0){if(depth>=64)return '';return `<div class="tree-children">${(folders||[]).map(f=>{const name=typeof f==='string'?f:(f.name||f.path||''),path=typeof f==='string'?[prefix,name].filter(Boolean).join('/'):f.path||[prefix,name].filter(Boolean).join('/');if(!path||visited.has(path))return '';const open=state.libraryExpanded.has(path),cached=state.libraryBrowseCache.get(libraryCacheKey(path)),count=state.libraryMissingOnly&&typeof f==='object'&&Number(f.file_count)>0?`<small class="tree-folder-count">${Number(f.file_count).toLocaleString()}</small>`:'';let childrenHtml='';if(open&&cached){const nextVisited=new Set(visited);nextVisited.add(path);childrenHtml=renderFolderTree(path,cached.folders||[],nextVisited,depth+1)}return `<div class="tree-node"><div class="tree-row">${state.selecting?`<input type="checkbox" class="folder-select" data-select-folder="${esc(path)}" data-source-id="" aria-label="Select folder ${esc(name)}" ${folderSelectionChecked(path,'')?'checked':''}>`:''}<button class="tree-expand" data-tree-toggle="${esc(path)}" aria-label="${open?'Collapse':'Expand'} ${esc(name)}">${open?'⌄':'›'}</button><button class="tree-name ${state.prefix===path?'selected':''}" data-prefix="${esc(path)}">▰ <span>${esc(name)}</span>${count}</button></div>${childrenHtml}</div>`}).join('')}</div>`}
  function getFilteredLibraryFiles(){
    let filtered=[...(state.libraryFiles||[])];
    if(state.libraryCategory==='photos')filtered=filtered.filter(f=>!isVideo(f)&&/\.(jpe?g|png|webp|gif|heic|heif|bmp|tiff)$/i.test(itemName(f)));
    else if(state.libraryCategory==='videos')filtered=filtered.filter(f=>isVideo(f)||!!f.is_video);
    else if(state.libraryCategory==='docs')filtered=filtered.filter(f=>/\.(pdf|docx?|xlsx?|txt|md|zip|tar|gz)$/i.test(itemName(f)));
    const sortBy=state.librarySort||'date-desc';
    filtered.sort((a,b)=>{
      if(sortBy==='name-asc')return itemName(a).localeCompare(itemName(b),undefined,{numeric:true,sensitivity:'base'});
      if(sortBy==='size-desc')return Number(b.size||0)-Number(a.size||0);
      const ta=Number(a.modified_time||a.capture_time||0), tb=Number(b.modified_time||b.capture_time||0);
      return sortBy==='date-asc'?ta-tb:tb-ta;
    });
    return filtered;
  }
  function renderLibraryFiles(shared=false){
    const filtered=getFilteredLibraryFiles();
    const visible=filtered.slice(0,state.libraryFileLimit), galleryId=`library-${++state.gallerySeq}`;
    state.galleries.set(galleryId,filtered.map(file=>galleryItem({...file,shared,source_id:shared?(file.source_id||state.source):file.source_id})));
    if(!visible.length){
      if(state.librarySearchQuery)return `<div class="empty">No files match “${esc(state.librarySearchQuery)}”. Try a different search.</div>`;
      if(!shared&&state.libraryMissingOnly)return '<div class="empty">No missing-on-disk files match this filter.</div>';
      const folders=(state.source?state.sharedBrowseCache.get(`${state.source}|${state.prefix}`):state.libraryBrowseCache.get(libraryCacheKey(state.prefix)))?.folders||[];
      return folders.length?'<div class="empty library-folder-empty">Choose a folder to browse its backed up files.</div>':'<div class="empty">No files in this category.</div>';
    }
    const viewClass=state.libraryView==='compact'?'is-compact':state.libraryView==='list'?'is-list':'';
    const groups=new Map();
    visible.forEach((f,i)=>{
      const ts=f.modified_time||f.capture_time;
      const d=new Date(typeof ts==='number'?ts*1000:Date.now());
      const key=`${d.toLocaleString('default',{month:'long'})} ${d.getFullYear()}`;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push({file:f,index:i});
    });
    let gridContent='';
    for(const [monthYear,items] of groups.entries()){
      gridContent+=`<div class="timeline-section"><div class="timeline-header"><h3>${esc(monthYear)}</h3><span>${items.length} ${items.length===1?'item':'items'}</span></div><div class="grid library-grid ${viewClass}">${items.map(({file,index})=>imgCard(file,{select:state.selecting,shared,galleryId,galleryIndex:index})).join('')}</div></div>`;
    }
    return `${gridContent}${visible.length<filtered.length?`<div class="load-more-wrap"><button class="button" data-action="library-more">Show more files (${filtered.length-visible.length} remaining)</button></div>`:''}`;
  }

  async function showShared(source,prefix=''){
    state.source=source;state.prefix=prefix;
    const s=state.shared.find(x=>x.id===source),key=`${source}|${prefix}`;
    let r=state.sharedBrowseCache.get(key);
    if(!r){r=await api(`/api/shared/${encodeURIComponent(source)}/browse?${dqs({prefix})}`);state.sharedBrowseCache.set(key,r)}
    await ensureFolderTreePath(prefix,source);const rootBrowse=state.sharedBrowseCache.get(`${source}|`)||r;
    state.libraryFiles=state.librarySearchQuery?await searchLibraryFiles(state.librarySearchQuery,source):r.files||[];state.libraryFileLimit=72;
    const trail=prefix?prefix.split('/').filter(Boolean):[];
    const crumbs=`<div class="breadcrumbs"><button data-shared-prefix="">${esc(s?.label||'Shared')}</button>${trail.map((p,i)=>`<span>›</span><button data-shared-prefix="${esc(trail.slice(0,i+1).join('/'))}">${esc(p)}</button>`).join('')}</div>`;
    const viewControls=`<div class="library-view-controls"><select id="library-sort" aria-label="Sort files"><option value="date-desc" ${state.librarySort==='date-desc'?'selected':''}>Newest first</option><option value="date-asc" ${state.librarySort==='date-asc'?'selected':''}>Oldest first</option><option value="name-asc" ${state.librarySort==='name-asc'?'selected':''}>Name A–Z</option><option value="size-desc" ${state.librarySort==='size-desc'?'selected':''}>Largest first</option></select><select id="library-view" aria-label="View density"><option value="grid" ${state.libraryView==='grid'?'selected':''}>Grid</option><option value="compact" ${state.libraryView==='compact'?'selected':''}>Compact</option><option value="list" ${state.libraryView==='list'?'selected':''}>List</option></select></div>`;
    content.innerHTML=`${heading(s?.label||'Shared folder','Browse, find, preview, and share files from this source.')}${state.shared.length?`<div class="source-tabs"><button class="pill" data-libtab="phone">Phone backup</button>${state.shared.map(x=>`<button class="pill ${x.id===source?'active':''}" data-source="${esc(x.id)}">${esc(x.label||'Shared folder')}</button>`).join('')}<button class="pill drive-add-source" type="button" data-open-drive-folder>＋ Google Drive</button></div>`:''}<div class="toolbar library-toolbar"><form class="library-search" data-library-search-form role="search"><label class="sr-only" for="file-search">Search shared folder</label><input id="file-search" type="search" value="${esc(state.librarySearchQuery)}" placeholder="Search this shared folder"><button class="button" type="submit">Search</button>${state.librarySearchQuery?'<button class="button subtle" type="button" data-action="clear-search">Clear</button>':''}</form><button class="button ${state.selecting?'primary':''}" data-action="toggle-select">${state.selecting?'Done':'Select'}</button>${state.selecting?'<button class="button subtle" type="button" data-action="select-all-visible">Select all</button>':''}<div data-selection-actions>${selectionActionsMarkup()}</div></div><div class="toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px"><div class="category-filters" style="margin-bottom:0">${[['all','All files'],['photos','Photos'],['videos','Videos'],['docs','Documents']].map(([id,l])=>`<button class="category-pill ${state.libraryCategory===id?'active':''}" data-category="${id}">${l}</button>`).join('')}</div>${viewControls}</div><div class="library-layout">${libraryTreeMarkup(s?.label||'Shared folder',source,renderSharedTree(source,'',rootBrowse.folders||[]))}<section class="library-content">${crumbs}<div id="library-list">${renderLibraryFiles(true)}</div></section></div>`;
    $$('[data-select-path]').forEach(box=>box.checked=state.selectedFiles.some(x=>x.path===box.dataset.selectPath&&x.source_type===(box.dataset.sourceType||'phone')&&x.source_key===(box.dataset.sourceKey||state.device)));syncFolderSelectionCheckboxes();
  }
  function renderSharedTree(source,prefix,folders,visited=new Set(),depth=0){if(depth>=64)return '';return `<div class="tree-children">${(folders||[]).map(f=>{const name=typeof f==='string'?f:(f.name||f.path||''),path=typeof f==='string'?[prefix,name].filter(Boolean).join('/'):f.path||[prefix,name].filter(Boolean).join('/');if(!path||visited.has(path))return '';const key=`${source}|${path}`,open=state.sharedExpanded.has(key),cached=state.sharedBrowseCache.get(key);let childrenHtml='';if(open&&cached){const nextVisited=new Set(visited);nextVisited.add(path);childrenHtml=renderSharedTree(source,path,cached.folders||[],nextVisited,depth+1)}return `<div class="tree-node"><div class="tree-row">${state.selecting?`<input type="checkbox" class="folder-select" data-select-folder="${esc(path)}" data-source-id="${esc(source)}" aria-label="Select folder ${esc(name)}" ${folderSelectionChecked(path,source)?'checked':''}>`:''}<button class="tree-expand" data-shared-tree-toggle="${esc(path)}" aria-label="${open?'Collapse':'Expand'} ${esc(name)}">${open?'⌄':'›'}</button><button class="tree-name ${state.prefix===path?'selected':''}" data-shared-prefix="${esc(path)}">▰ <span>${esc(name)}</span></button></div>${childrenHtml}</div>`}).join('')}</div>`}

  async function backupPage(){if(state.webAccountDevice){setPage('feed');return}content.innerHTML=`${heading('Back up files','Send photos and videos from this computer or a mounted phone to your backup folder.')}<div class="two-col"><div class="backup-drop" id="drop"><div class="brand-mark">↑</div><h3>Bring your files here</h3><p class="drop-label">Choose files or select a folder. Large videos stream automatically in resumable 8 MB chunks.</p><div class="toolbar" style="justify-content:center"><label class="button primary">Choose files<input id="file-input" type="file" multiple hidden></label><label class="button">Choose a folder<input id="folder-input" type="file" webkitdirectory directory multiple hidden></label></div><p class="days">${esc(device().display_name||device().device_name||'Selected device')} · already backed-up files are skipped automatically</p></div><div class="panel"><h3>How browser backup works</h3><p>Select local files, or a mounted phone folder in your system file picker. Folder paths are kept relative for easier browsing.</p><p>Files ≥ 8 MB upload in resumable chunks with pre-flight deduplication and live progress tracking.</p><span class="badge">RESUMABLE VERIFIED UPLOAD</span></div></div><div id="upload-list" class="upload-list"></div>`;const drop=$('#drop');drop.ondragover=e=>{e.preventDefault();e.stopPropagation();drop.style.borderColor='var(--lime)'};drop.ondragleave=()=>drop.style.borderColor='';drop.ondrop=e=>{e.preventDefault();e.stopPropagation();drop.style.borderColor='';startChunkedUpload([...e.dataTransfer.files])};$('#file-input').onchange=e=>{startChunkedUpload([...e.target.files]);e.target.value=''};$('#folder-input').onchange=e=>{startChunkedUpload([...e.target.files]);e.target.value=''}}
  function renderFreeupCandidates(){const files=state.freeupCandidates||[],shown=files.slice(0,state.freeupLimit);return `<div class="row-list cleanup-list">${shown.map(f=>`<div class="file-row"><span class="folder-icon">✓</span><div class="file-meta"><b title="${esc(f.path||f.relative_path||'Backed up file')}">${esc(f.path||f.relative_path||'Backed up file')}</b><small>${nice(f.size)} · safe copy on server</small></div></div>`).join('')}</div>${shown.length<files.length?`<div class="load-more-wrap"><button class="button" data-action="freeup-more">Show ${Math.min(100,files.length-shown.length)} more <span class="muted">(${(files.length-shown.length).toLocaleString()} remaining)</span></button></div>`:''}`}
  async function freeupPage(){const r=await api(`/api/cleanup/candidates?${qs({source_id:state.device})}`);const files=r.candidates||[];state.freeupCandidates=files;state.freeupLimit=80;content.innerHTML=`${heading('Free up space','See which phone files have a verified server copy.')}<div class="panel"><div class="stats"><div class="stat"><span>Verified candidates</span><b>${Number(r.count||files.length).toLocaleString()}</b></div><div class="stat"><span>Potential space</span><b>${nice(r.total_size||0)}</b></div></div><p>These files are backed up and can be reviewed in the Android app’s Free Up Space flow, which verifies the local copy before deleting it from your phone.</p><span class="badge">SERVER COPY VERIFIED</span></div>${files.length?`<div id="cleanup-candidates">${renderFreeupCandidates()}</div>`:'<div class="empty" style="margin-top:16px">No files are ready for cleanup on this device.</div>'}`}
  document.addEventListener('click',e=>{const more=e.target.closest('[data-action="freeup-more"]');if(!more)return;state.freeupLimit=Math.min(state.freeupCandidates.length,state.freeupLimit+100);const host=$('#cleanup-candidates');if(host)host.innerHTML=renderFreeupCandidates()});
  async function notificationsPage(){const r=await api(`/api/notifications/pending?${dqs({})}`);const posts=r.posts||[];content.innerHTML=`${heading('Notifications','New shares and updates from your connected devices.',posts.length?'<button class="button" data-action="mark-seen">Mark all seen</button>':'')}<div class="row-list">${posts.map(p=>`<article class="file-row"><span class="folder-icon">✳</span><div class="file-meta"><b>${esc(p.caption||p.post_title||'New shared post')}</b><small>${esc(p.shared_by_name||p.shared_by||'A device')} · ${esc(when(p.created_at||p.shared_at||p.timestamp))}</small></div><button class="button subtle" data-go="feed">Open feed</button></article>`).join('')}</div>${posts.length?'':'<div class="empty">You’re all caught up.</div>'}`;state.notificationGroups=posts.map(p=>p.share_group_id).filter(Boolean)}
  async function uploadFiles(files){if(!files.length||state.uploadBusy)return;state.uploadBusy=true;const list=$('#upload-list');if(!list)return;list.innerHTML=`<div class="panel"><b>Uploading ${files.length} item${files.length===1?'':'s'}…</b><div class="progress"><i id="upload-progress"></i></div><p id="upload-status" class="days" style="margin:9px 0 0">Preparing upload</p><div id="upload-items"></div></div>`;let ok=0,skipped=0,errors=[];for(let i=0;i<files.length;i++){const f=files[i],path=(f.webkitRelativePath||f.name).replace(/\\/g,'/'),modified=Math.floor((f.lastModified||Date.now())/1000);$('#upload-status').textContent=`${i+1} of ${files.length} · ${path}`;try{const query=qs({relative_path:path,modified_time:modified,size:f.size,device_id:state.device});const result=await api(`/upload/raw?${query}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:f});if(result?.skipped)skipped++;else ok++}catch(e){errors.push(`${path}: ${e.message}`)}$('#upload-progress').style.width=`${Math.round((i+1)/files.length*100)}%`}state.uploadBusy=false;$('#upload-status').textContent=`Finished · ${ok} uploaded · ${skipped} already current · ${errors.length} errors`;if(errors.length)$('#upload-items').innerHTML=`<p class="error">${errors.map(esc).join('<br>')}</p>`;showToast(errors.length?`${ok} uploaded, ${errors.length} failed`:`${ok} files backed up`);}
  function renderRecentMemoryDays(){
    const days=state.recentMemoryDays||[];
    if(!days.length)return '<div class="empty">No recent memories were found.</div>';
    const visibleDays=days.slice(0,state.recentDaysLimit);
    const groups=visibleDays.map((day,index)=>{
      const xs=(day.groups||[]).flatMap(group=>group.items||[]);
      if(!xs.length)return '';
      const limit=state.recentExpandedDays.has(index)?xs.length:Math.min(24,xs.length);
      const date=day.date||{};
      const dateLabel=when(`${date.year||''}-${String(date.month||1).padStart(2,'0')}-${String(date.day||1).padStart(2,'0')}`);
      const more=xs.length>limit?`<div class="load-more-wrap"><button class="button" data-memory-load="items" data-memory-day="${index}">Show ${Math.min(24,xs.length-limit)} more <span class="muted">(${(xs.length-limit).toLocaleString()} remaining)</span></button></div>`:'';
      const daysAgo=Number(day.days_ago||0);
      return `<section class="memory-group"><div class="section-head"><h3>${esc(dateLabel)}</h3><span class="muted">${day.is_today?'Today':`${daysAgo} ${daysAgo===1?'day':'days'} ago`}</span></div>${galleryCards(xs.slice(0,limit),{gridClass:'memory-grid'})}${more}</section>`;
    }).join('');
    const moreDays=days.length>visibleDays.length?`<div class="load-more-wrap"><button class="button" data-memory-load="days">Load 3 older days <span class="muted">(${(days.length-visibleDays.length).toLocaleString()} remaining)</span></button></div>`:'';
    return `${groups||'<div class="empty">No recent memories were found.</div>'}${moreDays}`;
  }
  function renderMemoryQuiz(){
    const items=state.quizItems||[];
    if(!items.length)return '<div class="empty">Not enough indexed photos are ready for a year quiz.</div>';
    if(state.quizIndex>=items.length)return `<section class="memory-quiz-result panel"><span class="eyebrow">QUIZ COMPLETE</span><h2>You got ${state.quizScore} of ${items.length} right</h2><p class="muted">Your memories are safe in your library. Play again to get a fresh set.</p><button class="button primary" data-action="quiz-restart">Play again</button></section>`;
    const q=items[state.quizIndex];
    return `<article class="panel quiz-memory" data-answer="${esc(q.correct_year)}"><div class="memory-quiz-photo" aria-label="Memory photo">${memoryFeatureMedia(q)}</div><div class="quiz-copy"><div class="quiz-progress"><span>MEMORY ${state.quizIndex+1} OF ${items.length}</span><span>${state.quizScore} correct</span></div><h3>What year was this photo taken?</h3><div class="quiz-options">${(q.options||[]).map(o=>`<button type="button" data-quiz-option>${esc(o)}</button>`).join('')}</div><p class="quiz-feedback muted" aria-live="polite">Choose a year to check your answer.</p><button class="button primary hidden" data-quiz-next>${state.quizIndex+1===items.length?'See results':'Next memory'}</button></div></article>`;
  }
  function renderFlashback(){
    const items=state.flashbackItems||[],index=state.flashbackIndex,item=items[index];
    if(!item)return '<div class="empty flashback-empty">No flashbacks are ready yet.</div>';
    const years=Number(item.years_ago||0),date=when(item.capture_time);
    return `<article class="panel flashback-card"><div class="memory-feature-photo flashback-photo">${memoryFeatureMedia(item)}</div><div class="memory-feature-copy flashback-copy"><span class="badge">${years} ${years===1?'YEAR':'YEARS'} AGO</span><h2>A moment from ${item.year?esc(item.year):'your past'}</h2>${date?`<p class="flashback-date">${esc(date)}</p>`:''}<p class="muted">From ${esc(item.source_label||'Your backup')}</p><div class="flashback-navigation" aria-label="Flashback navigation"><button class="button subtle" type="button" data-flashback-nav="previous" aria-label="Previous flashback" ${index===0||state.flashbackLoading?'disabled':''}>← Previous</button><button class="button primary" type="button" data-flashback-nav="next" aria-label="Next flashback" ${state.flashbackLoading?'disabled':''}>${state.flashbackLoading?'Finding…':'Next flashback →'}</button></div><div class="flashback-progress" aria-live="polite">${index+1} ${index===0?'flashback':'flashbacks'} viewed</div><p class="flashback-status" role="status">${esc(state.flashbackError||(state.flashbackLoading?'Finding another moment…':''))}</p></div></article>`;
  }
  function renderWrappedMode(data){
    const currentYear=new Date().getFullYear(), selectedYear=Number(state.wrappedYear||currentYear);
    const years=Array.from({length:6},(_,i)=>currentYear-i);
    const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const fullMonths=['January','February','March','April','May','June','July','August','September','October','November','December'];
    const counts=data.month_counts||{};
    const values=months.map((_,i)=>Number(counts[String(i+1)]||0));
    const maxVal=Math.max(1,...values);
    const peakMonth=data.busiest_month?fullMonths[Number(data.busiest_month)-1]:'';
    return `<div class="panel">
      <div class="wrapped-header-bar">
        <div>
          <p class="eyebrow">${selectedYear} IN PHOTOS</p>
          <h3>Your Year in Review</h3>
        </div>
        <div class="toolbar" style="margin:0">
          <select id="wrapped-year-select" aria-label="Select year">${years.map(y=>`<option value="${y}" ${y===selectedYear?'selected':''}>${y}</option>`).join('')}</select>
          <button class="button primary" type="button" data-action="open-rewind-for-year" data-year="${selectedYear}">▶ Build ${selectedYear} Rewind</button>
        </div>
      </div>
      <div class="stats">
        <div class="stat"><span>Photos</span><b>${Number(data.photos||0).toLocaleString()}</b></div>
        <div class="stat"><span>Videos</span><b>${Number(data.videos||0).toLocaleString()}</b></div>
        <div class="stat"><span>Total items</span><b>${Number(data.total||0).toLocaleString()}</b></div>
        <div class="stat"><span>Library size</span><b>${nice(data.total_size||0)}</b></div>
      </div>
      ${peakMonth?`<p style="margin-top:8px">Busiest month: <b>${esc(peakMonth)}</b> with <b>${Number(data.busiest_month_count||0).toLocaleString()}</b> captured memories.</p>`:'<p class="muted">Your monthly breakdown will grow as your phone backup is indexed.</p>'}
      <div class="wrapped-chart" role="img" aria-label="Monthly media count chart for ${selectedYear}">
        ${months.map((lbl,idx)=>{
          const val=values[idx], pct=Math.round((val/maxVal)*100), isPeak=data.busiest_month&&(idx+1)===Number(data.busiest_month);
          return `<div class="wrapped-bar-col ${isPeak?'is-peak':''}" title="${fullMonths[idx]}: ${val} items"><span class="wrapped-bar-count">${val||''}</span><div class="wrapped-bar-track"><div class="wrapped-bar-fill" style="height:${val?Math.max(6,pct):2}%"></div></div><span class="wrapped-bar-label">${lbl}</span></div>`;
        }).join('')}
      </div>
    </div>`;
  }

  function renderRewindStudio(){
    const currentYear=new Date().getFullYear(), selectedYear=Number(state.rewindYear||currentYear);
    const years=Array.from({length:6},(_,i)=>currentYear-i);
    const months=[['','Entire year'],['1','January'],['2','February'],['3','March'],['4','April'],['5','May'],['6','June'],['7','July'],['8','August'],['9','September'],['10','October'],['11','November'],['12','December']];
    const st=state.rewindStatus||{};
    const statusText=String(st.status||'not_generated').toLowerCase();
    const isBuilding=statusText==='generating'||statusText==='building'||statusText==='queued'||statusText==='rendering'||statusText==='pending';
    const isReady=statusText==='ready'||!!st.ready||!!st.exists;
    const isNone=statusText==='none';
    const isFailed=statusText==='failed';
    const mParam=state.rewindMonth?{month:Number(state.rewindMonth)}:{};
    const streamUrl=`/api/memories/rewind/stream?${dqs({year:selectedYear,...mParam,token:state.key})}`;
    const downloadUrl=`/api/memories/rewind/download?${dqs({year:selectedYear,...mParam,token:state.key})}`;
    const statusMsg=isReady
      ?'Rewind montage is ready to watch and download.'
      :isBuilding
        ?'Rendering video segments on server… (you can keep browsing)'
        :isNone
          ?'No indexed photos or videos found for this timeframe.'
          :isFailed
            ?'Last render attempt failed. Try re-indexing or another timeframe.'
            :'Choose a year and click Generate Rewind.';
    return `<div class="rewind-studio">
      <div class="rewind-controls-card">
        <div>
          <p class="eyebrow">SERVER VIDEO RENDERER</p>
          <h3>Rewind Montage Studio</h3>
          <p class="muted" style="margin-top:6px">Generate a vertical 1080×1920 highlight reel with Ken Burns transitions and music directly on your server.</p>
        </div>
        <div class="rewind-form-grid">
          <div class="rewind-form-field">
            <label for="rewind-year">Year</label>
            <select id="rewind-year">${years.map(y=>`<option value="${y}" ${y===selectedYear?'selected':''}>${y}</option>`).join('')}</select>
          </div>
          <div class="rewind-form-field">
            <label for="rewind-month">Month (optional)</label>
            <select id="rewind-month">${months.map(([val,lbl])=>`<option value="${val}" ${String(state.rewindMonth||'')===val?'selected':''}>${lbl}</option>`).join('')}</select>
          </div>
        </div>
        <div class="toolbar" style="margin:0;flex-wrap:wrap">
          <button class="button primary" type="button" data-action="generate-rewind" ${isBuilding||isNone?'disabled':''}>${isBuilding?'Rendering Rewind…':isReady?'↻ Re-generate Rewind':'✦ Generate Rewind'}</button>
          ${isReady?`<a class="button" href="${esc(downloadUrl)}" download>⬇ Download MP4</a>`:''}
        </div>
        <div class="rewind-status-box">
          <div class="toolbar" style="justify-content:space-between;margin:0 0 6px"><span class="muted" style="font-size:12px">${esc(st.message||statusMsg)}</span></div>
          ${isBuilding?`<div class="rewind-progress-track"><div class="rewind-progress-fill" style="width:65%"></div></div>`:''}
        </div>
      </div>
      <div class="rewind-stage-card">
        <div class="rewind-player-frame">
          ${isReady?`<video controls playsinline preload="metadata" src="${esc(streamUrl)}"></video><div class="video-speed-picker rewind-speed-picker" data-video-speed-picker="rewind"><button class="rewind-speed-btn ${state.videoPlaybackRate!==1?'active':''}" type="button" data-video-speed-toggle aria-label="Playback speed (${esc(formatReelSpeed(state.videoPlaybackRate))})" aria-haspopup="menu" aria-expanded="false" title="Playback speed">${esc(formatReelSpeed(state.videoPlaybackRate))}</button><div class="video-speed-menu hidden" role="menu" aria-label="Playback speed options">${speedMenuOptionsHtml(state.videoPlaybackRate,'data-video-speed')}</div></div>`:`<div class="empty" style="padding:24px;border:0;background:transparent">${isBuilding?'Rendering your Rewind montage…':isNone?'No media available for this period.':'Your rendered Rewind video will play here.'}</div>`}
        </div>
      </div>
    </div>`;
  }

  async function loadRewindStatus(){
    if(state.rewindPollTimer){clearTimeout(state.rewindPollTimer);state.rewindPollTimer=null}
    const year=Number(state.rewindYear||new Date().getFullYear());
    const params={year,...(state.rewindMonth?{month:Number(state.rewindMonth)}:{})};
    try{
      state.rewindStatus=await api(`/api/memories/rewind/status?${dqs(params)}`);
    }catch{state.rewindStatus={status:'not_generated'}}
    const host=$('.memories-body');
    if(host&&state.page==='memories'&&state.memoryMode==='rewind'){
      host.innerHTML=renderRewindStudio();
      bindNormalVideoSpeed(host.querySelector('.rewind-player-frame video'));
      const s=String(state.rewindStatus?.status||'').toLowerCase();
      if(s==='generating'||s==='building'||s==='queued'||s==='rendering'||s==='pending'){
        state.rewindPollTimer=setTimeout(()=>void loadRewindStatus(),2500);
      }
    }
  }

  function renderRouletteMemory(data, message=''){
    if(!data?.relative_path)return `<div class="empty">${esc(message||'No memories available to spin through yet.')}</div>`;
    return `<div class="roulette-memory"><div class="memory-feature-photo">${memoryFeatureMedia(data)}</div><div class="memory-feature-copy"><p class="eyebrow">A RANDOM MEMORY</p><h2>${esc(data.title||data.message||'A moment from your backup')}</h2><p class="muted">${esc(data.source_label||'Your backup')} ${data.year?`· ${esc(data.year)}`:''}</p>${message?`<p class="muted" role="status">${esc(message)}</p>`:''}<button type="button" class="button primary" data-action="roulette">${message?'Finding another memory…':'Surprise me again'}</button></div></div>`;
  }

  async function loadNextRouletteMemory(button){
    if(state.rouletteLoading||!button)return;
    state.rouletteLoading=true;
    button.disabled=true;
    button.textContent='Finding another memory…';
    const host=$('.memories-body');
    let loaded=false;
    try{
      const data=await api(`/api/memories/roulette?${dqs({})}`);
      if(host?.isConnected&&state.page==='memories'&&state.memoryMode==='roulette'){
        host.innerHTML=renderRouletteMemory(data);
        loaded=true;
      }
    }catch(err){
      if(host?.isConnected&&state.page==='memories'&&state.memoryMode==='roulette'){
        const current=host.querySelector('.roulette-memory');
        const status=current?.querySelector('.roulette-status');
        if(status)status.textContent=err.message||'Could not load another memory.';
        else if(current){const copy=current.querySelector('.memory-feature-copy');copy?.insertAdjacentHTML('beforeend',`<p class="muted roulette-status" role="status">${esc(err.message||'Could not load another memory.')}</p>`)}
      }
    }finally{
      state.rouletteLoading=false;
      if(!loaded&&button.isConnected){button.disabled=false;button.textContent='Surprise me again'}
    }
  }

  async function memoriesPage(){
    const mode=state.memoryMode||'today';if(mode==='places'){await placesMemoryPage();return}let data={};const params={local_date:new Date().toLocaleDateString('en-CA'),tz_offset_minutes:new Date().getTimezoneOffset()};
    if(mode==='today')data=await api(`/api/memories/today?${dqs(params)}`);else if(mode==='recent')data=await api(`/api/memories/recent?${dqs({days:30,...params})}`);else if(mode==='flashback')data=await api(`/api/memories/flashback?${dqs(params)}`);else if(mode==='places')data=await api(`/api/memories/places?${dqs({refresh:0})}`);else if(mode==='quiz')data=await api(`/api/memories/quiz?${dqs({count:10})}`);else if(mode==='roulette')data=await api(`/api/memories/roulette?${dqs({})}`);else if(mode==='wrapped')data=await api(`/api/memories/wrapped?${dqs({year:state.wrappedYear||new Date().getFullYear()})}`);
    const tabs=[['today','On this day'],['recent','Recent'],['flashback','Flashback'],['places','Places'],['quiz','Quiz'],['roulette','Surprise me'],['wrapped','Year in review'],['rewind','Rewind Studio']];let body='';
    const photoGrid=xs=>xs?.length?galleryCards(xs,{gridClass:'memory-grid'}):'<p class="muted">No photos found in this memory.</p>';
    if(mode==='today'){
      const groups=data.groups||[];
      const allTodayItems=groups.flatMap(g=>(g.items||[]).map(it=>({...it,years_ago:g.years_ago,year:g.year})));
      const storyBtn=allTodayItems.length?`<div class="story-hero-banner"><button class="story-play-hero-btn" data-action="play-story"><span class="story-play-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg></span><span><b>Play Today’s Story</b><small>${allTodayItems.length} memories from this day</small></span></button></div>`:'';
      state.storyItems=allTodayItems;
      body=groups.length?`${storyBtn}${groups.map(g=>{const years=Number(g.years_ago||0);return `<section class="memory-group"><div class="section-head"><h3>${esc(g.year||'Earlier years')}</h3><span class="muted">${years} ${years===1?'year':'years'} ago</span></div>${photoGrid(g.items||[])}</section>`}).join('')}`:'<div class="empty">No memories from this date yet. Your phone backup will appear here as media is indexed.</div>';
    }
    else if(mode==='recent'){state.recentMemoryDays=data.days||[];state.recentDaysLimit=3;state.recentExpandedDays=new Set();body=renderRecentMemoryDays()}
    else if(mode==='flashback'){state.flashbackItems=data?.relative_path?[data]:[];state.flashbackIndex=0;state.flashbackLoading=false;state.flashbackError='';body=renderFlashback()}
    else if(mode==='quiz'){state.quizItems=data.items||[];state.quizIndex=0;state.quizScore=0;state.quizAnswered=false;body=renderMemoryQuiz()}
    else if(mode==='roulette'){body=renderRouletteMemory(data)}
    else if(mode==='places'){const places=data.places||[];body=places.length?`<div class="grid place-grid">${places.map(p=>`<button class="trip-card place-card" data-place="${esc(p.cluster_key||p.id||'')}">${p.cover?`<img loading="lazy" src="${esc(thumbPath(p.cover))}" alt="${esc(placeLabel(p))}" onerror="this.style.display='none'">`:''}<div class="place-copy"><span class="folder-icon">⌖</span><h3>${esc(placeLabel(p))}</h3><small class="muted">${esc(p.count||p.media_count||'')} memories</small></div></button>`).join('')}</div>`:'<div class="empty">Places will appear as your backed up photos are indexed.</div>'}
    else if(mode==='wrapped'){body=renderWrappedMode(data)}
    else if(mode==='rewind'){body='<div class="loading">Loading Rewind Studio…</div>'}
    content.innerHTML=`<div class="memories-page">${heading('Memories','Rediscover photos, places and moments from your phone backup.','<button class="button subtle" data-action="reindex">↻ Re-index</button>')}<div class="pills">${tabs.map(([id,label])=>`<button class="pill ${mode===id?'active':''}" data-memory="${id}">${label}</button>`).join('')}</div><div class="memories-body">${body}</div></div>`;
    if(mode==='rewind')await loadRewindStatus();
  }

  async function placesMemoryPage(){
    const tabs=[['today','On this day'],['recent','Recent'],['flashback','Flashback'],['places','Places'],['quiz','Quiz'],['roulette','Surprise me'],['wrapped','Year in review'],['rewind','Rewind Studio']];
    const run=++state.placeNameRun,isCurrent=()=>state.page==='memories'&&state.memoryMode==='places';
    content.innerHTML=`<div class="memories-page">${heading('Memories','Rediscover photos, places and moments from your phone backup.','<button class="button subtle" data-action="reindex">↻ Re-index</button>')}<div class="pills">${tabs.map(([id,label])=>`<button class="pill ${id==='places'?'active':''}" data-memory="${id}">${label}</button>`).join('')}</div><div class="memories-body"><div id="memory-places-grid" class="grid place-grid"><div class="loading">Loading places…</div></div></div></div>`;
    const grid=$('#memory-places-grid');
    try{
      const data=await api(`/api/memories/places?${dqs({refresh:0})}`);
      if(run!==state.placeNameRun||!isCurrent()||!grid?.isConnected)return;
      const places=data.places||[];
      if(!places.length){grid.outerHTML='<div class="empty">Places will appear as your backed up photos are indexed.</div>';return}
      grid.replaceChildren();
      for(const place of places){
        if(run!==state.placeNameRun||!isCurrent()||!grid.isConnected)return;
        grid.insertAdjacentHTML('beforeend',placeCardMarkup(place));
        await new Promise(resolve=>requestAnimationFrame(resolve));
      }
      void resolvePlaceNames(places,run,isCurrent,place=>{
        const title=[...grid.querySelectorAll('[data-place-title]')].find(node=>node.dataset.placeTitle===(place.cluster_key||place.id));
        if(title)title.textContent=placeLabel(place);
      });
    }catch(err){if(run===state.placeNameRun&&isCurrent()&&grid?.isConnected)grid.outerHTML=`<div class="empty">Could not load places. <button class="link-button" data-memory="places">Try again</button><small>${esc(err.message||'')}</small></div>`}
  }

  async function tripsPage(){
    const run=++state.placeNameRun,isCurrent=()=>state.page==='trips';
    content.innerHTML=`${heading('Places & trips','Explore photo collections grouped by location and time.','<button class="button subtle" data-action="recluster">↻ Refresh trips</button>')}<div class="places-map-container"><div id="places-map"></div><div id="places-map-status" class="muted">Loading place map…</div></div><h3 style="margin:24px 0 12px;font-size:18px">Trip Albums</h3><div id="trip-albums" class="grid trips-grid"><div class="loading">Loading trips…</div></div>`;
    void api(`/api/trips?${dqs({refresh:0})}`).then(async result=>{
      const host=$('#trip-albums');if(run!==state.placeNameRun||!isCurrent()||!host?.isConnected)return;
      const list=result.trips||result.items||[];
      if(!list.length){host.outerHTML='<div class="empty">Trips appear after your backed up photos with location data are indexed.</div>';return}
      host.replaceChildren();
      for(const trip of list){if(run!==state.placeNameRun||!isCurrent()||!host.isConnected)return;host.insertAdjacentHTML('beforeend',tripCardMarkup(trip));await new Promise(resolve=>requestAnimationFrame(resolve))}
    }).catch(err=>{const host=$('#trip-albums');if(run===state.placeNameRun&&isCurrent()&&host?.isConnected)host.innerHTML=`<div class="empty">Could not load trips. <button class="button subtle" data-go="trips">Try again</button><small>${esc(err.message||'')}</small></div>`});
    void api(`/api/memories/places?${dqs({refresh:0})}`).then(result=>{
      if(run!==state.placeNameRun||!isCurrent()||!$('#places-map')?.isConnected)return;
      const places=result.places||[];$('#places-map-status')?.remove();
      if(!places.length){showPlacesMapEmpty('Place locations will appear after media is indexed.');return}
      initPlacesMap(places);
      void resolvePlaceNames(places,run,isCurrent,place=>activePlaceMarkers.get(place.cluster_key||place.id)?.setPopupContent(placePopupMarkup(place)));
    }).catch(()=>{if(run===state.placeNameRun&&isCurrent()&&$('#places-map')?.isConnected)showPlacesMapEmpty('Could not load places. Refresh trips to try again.')});
  }

  async function activityPage(){const hist=await api(`/api/sync/history?${dqs({offset:0,limit:50})}`),dev={devices:state.devices};const rows=hist.sessions||hist.history||hist.items||[];content.innerHTML=`${heading('Backup activity','Your recent sync sessions and backup status.','<button class="button subtle" data-action="reload">↻ Refresh</button>')}<div class="stats"><div class="stat"><span>Backed up items</span><b>${Number(device().total_files||device().files_backed_up||0).toLocaleString()}</b></div><div class="stat"><span>Device</span><b style="font-size:14px">${esc(device().display_name||device().device_name||'')}</b></div><div class="stat"><span>Paired devices</span><b>${(dev.devices||[]).length}</b></div><div class="stat"><span>Connection</span><b style="font-size:15px;color:var(--lime)">Online</b></div></div>${rows.length?`<div class="row-list">${rows.map(x=>`<div class="file-row"><span class="folder-icon">${String(x.status||'').toLowerCase().includes('error')?'!':'✓'}</span><div class="file-meta"><b>${esc(x.device_name||'Backup session')} · ${esc(x.status||x.outcome||'complete')}</b><small>${esc(when(x.started_at||x.created_at))} · ${Number(x.uploaded||x.files_uploaded||0)} uploaded · ${Number(x.skipped||x.files_skipped||0)} skipped · ${Number(x.errors||x.files_failed||0)} errors</small></div></div>`).join('')}</div>`:'<div class="empty">No backup sessions recorded for this device yet.</div>'}`}
  async function settingsPage(){const d=device(),accountUser=!!state.webAccountDevice;content.innerHTML=`${heading('Settings',accountUser?'Manage your linked browser session and device profile.':'Manage your web connection and device preferences.')}<div class="settings-page-layout"><div class="settings-card panel"><div class="settings-card-header"><div class="settings-card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="3"/><circle cx="12" cy="18" r="1"/></svg></div><div><h3>Connected device</h3><p class="muted">${accountUser?'This browser is linked to your Android account.':'Choose which device’s library and activity to browse.'}</p></div></div><div class="settings-form-row">${accountUser?`<span class="badge">${esc(d.display_name||d.device_name||'Your device')}</span>`:`<div class="settings-field"><label for="settings-device">Active device</label><select id="settings-device" class="settings-device-select">${state.devices.map(x=>`<option value="${esc(x.device_id)}" ${x.device_id===state.device?'selected':''}>${esc(x.display_name||x.device_name||x.device_id)}</option>`).join('')}</select></div>`}</div><div class="settings-form-row"><div class="settings-field"><label for="username">Display name</label><div class="toolbar settings-name-toolbar"><input id="username" placeholder="Display name" value="${esc(d.username||'')}"><button class="button primary" data-action="save-username">Save name</button></div></div></div></div><div class="settings-card panel"><div class="settings-card-header"><div class="settings-card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg></div><div><h3>Server connection</h3><p class="muted">Connected to the Phone Backup server running at this address.</p></div></div><div class="settings-server-row"><div class="status-indicator-pill"><span class="device-status-dot"></span><span>Online</span></div><span class="badge server-host-badge">${esc(location.host)}</span></div>${accountUser?'':`<div class="settings-admin-link-row"><a class="button" href="/admin">Open server admin ↗</a></div>`}</div><div class="settings-card panel"><div class="settings-card-header"><div class="settings-card-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg></div><div class="appearance-copy"><h3>Appearance</h3><p class="muted">Applies to this browser and the admin console.</p></div></div><div class="appearance-setting"><div class="appearance-control"><label for="settings-theme">Theme</label><select id="settings-theme" aria-label="Theme"><option value="system">System default</option><option value="light">Light</option><option value="dark">Dark</option></select></div></div></div></div>`;$('#settings-theme').value=localStorage.getItem('pb_theme')||'dark'}
  function applyViewerZoom(z=1){
    state.viewerZoom=Math.max(1,Math.min(4,Number(z)||1));
    const img=$('#viewer-body img');
    if(img){
      img.style.transform=state.viewerZoom>1?`scale(${state.viewerZoom})`:'';
      img.style.cursor=state.viewerZoom>1?'zoom-out':'zoom-in';
    }
    const resetBtn=$('[data-viewer-zoom-reset]');
    if(resetBtn)resetBtn.textContent=`${Math.round(state.viewerZoom*100)}%`;
  }

  async function openItem(it,items=[it],index=0){
    pauseAllVideos();
    state.viewerItems=items;state.viewerIndex=index;state.viewerZoom=1;
    const item=state.viewerItems[state.viewerIndex]||it;
    const name=itemName(item);
    const isVid=!!item.video||!!item.is_video||isVideo(item);
    const shared=!!item.shared||(item.source_type&&item.source_type!=='phone');
    const sourceId=item.source_id||item.source_key||(item.shared?state.source:'');
    const auth={device_id:state.device,token:state.key};
    const itemPath=item.path||item.relative_path||item.file_path||'';
    const download=item.share_id
      ?`/api/share/${encodeURIComponent(item.share_id)}/download?${qs(auth)}`
      :shared
        ?`/api/shared/${encodeURIComponent(sourceId)}/download?${qs({...auth,relative_path:itemPath})}`
        :`/api/files/download?${qs({...auth,path:itemPath})}`;
    const media=(isVid||isImage(item)||!!item.share_id)
      ?item.share_id
        ?`/api/share/${encodeURIComponent(item.share_id)}/preview?${qs(auth)}`
        :shared
          ?`/api/shared/${encodeURIComponent(sourceId)}/preview?${qs({...auth,relative_path:itemPath})}`
          :`/api/files/preview?${qs({...auth,path:itemPath})}`
      :download;
    const poster=isVid?thumbPath(item,shared):'';
    const view=$('#viewer'),body=$('#viewer-body');
    $('#viewer-caption').innerHTML=`<div class="viewer-dock-pill"><span class="viewer-file-name">${esc(name)}</span>${state.viewerItems.length>1?`<span class="viewer-index-badge">${index+1} of ${state.viewerItems.length}</span>`:''}<a class="button primary viewer-dl-btn" href="${esc(download)}" download><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="btn-svg"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg> Download</a></div>`;
    body.innerHTML=isVid
      ?`<video controls playsinline preload="metadata" poster="${esc(poster)}" src="${esc(media)}"></video>`
      :`<img src="${esc(media)}" alt="${esc(name)}">`;
    const preview=body.querySelector('img,video');
    if(isVid&&preview)bindNormalVideoSpeed(preview);
    preview?.addEventListener('error',()=>{
      body.innerHTML=`<div class="preview-error"><span class="preview-error-icon" aria-hidden="true">!</span><b>Preview unavailable</b><p>This file could not be opened here. You can still download the original.</p><a class="button primary" href="${esc(download)}" download>Download file</a></div>`;
    },{once:true});
    if(!isVid&&preview){
      preview.addEventListener('click',()=>applyViewerZoom(state.viewerZoom>1?1:2));
    }
    const strip=$('#viewer-filmstrip');
    if(strip){
      if(state.viewerItems.length>1){
        const start=Math.max(0,index-10), end=Math.min(state.viewerItems.length,index+11);
        strip.classList.remove('hidden');
        strip.innerHTML=state.viewerItems.slice(start,end).map((entry,relIdx)=>{
          const realIdx=start+relIdx;
          const t=thumbPath(entry,!!entry.shared||(entry.source_type&&entry.source_type!=='phone'));
          return `<button type="button" class="viewer-film-thumb ${realIdx===index?'is-active':''}" data-viewer-jump="${realIdx}" aria-label="View item ${realIdx+1}"><img loading="lazy" src="${esc(t)}" alt=""></button>`;
        }).join('');
        strip.querySelector('.is-active')?.scrollIntoView({inline:'center',block:'nearest'});
      }else{
        strip.classList.add('hidden');
        strip.innerHTML='';
      }
    }
    $$('.viewer-nav').forEach(b=>b.classList.toggle('hidden',state.viewerItems.length<2));
    $('[data-viewer-fullscreen]')?.classList.toggle('hidden',isVid);
    $$('[data-viewer-zoom-in],[data-viewer-zoom-out],[data-viewer-zoom-reset]').forEach(b=>b.classList.toggle('hidden',isVid));
    const viewerSpeedPicker=$('[data-video-speed-picker="viewer"]');
    if(viewerSpeedPicker){
      viewerSpeedPicker.classList.toggle('hidden',!isVid);
      closeVideoSpeedMenus();
      if(isVid)syncVideoSpeedControls(state.videoPlaybackRate);
    }
    $('[data-viewer-share]')?.classList.toggle('hidden',!item.path);
    applyViewerZoom(1);
    if(!view.open)view.showModal();
    strip?.querySelector('.is-active')?.scrollIntoView({inline:'center',block:'nearest'});
    const metaPanel=$('#viewer-metadata');
    if(metaPanel&&!metaPanel.classList.contains('hidden')){loadViewerMetadata().catch(()=>{});}
  }

  function setShareDialogHeader(title,subtitle){const dialog=$('#repost-dialog');if(!dialog)return;const header=dialog.querySelector('.social-dialog-panel > header > div');let titleNode=$('#share-dialog-title')||header?.querySelector('h2'),subtitleNode=$('#share-dialog-subtitle')||header?.querySelector('p');if(header&&!titleNode){titleNode=document.createElement('h2');titleNode.id='share-dialog-title';header.prepend(titleNode)}if(header&&!subtitleNode){subtitleNode=document.createElement('p');subtitleNode.id='share-dialog-subtitle';(titleNode?.nextSibling?header.insertBefore(subtitleNode,titleNode.nextSibling):header.append(subtitleNode))}if(titleNode)titleNode.textContent=title;if(subtitleNode)subtitleNode.textContent=subtitle}
  async function openReelComments(reel,card){const dialog=$('#reel-comments-dialog'),body=$('#reel-comments-body'),video=card?.querySelector('video');if(!dialog||!body)return;state.reelCommentContext={reel,card,mediaId:reel.media_id};state.commentResumeVideo=!!video&&!video.paused;if(video)video.pause();$('#reel-comments-subtitle').textContent=`${Number(reel.comment_count||0)} comments`;body.innerHTML='<div class="comment-loading">Loading comments…</div>';if(!dialog.open)dialog.showModal();await refreshReelComments()}
  async function refreshReelComments(){const context=state.reelCommentContext,body=$('#reel-comments-body');if(!context||!body)return;try{const res=await api(`/api/media/${context.mediaId}/comments?${dqs({scope:'reel'})}`),comments=res.comments||[];body.innerHTML=`<div class="social-comment-list">${comments.map(c=>`<article class="social-comment"><span class="avatar">${esc((c.display_name||'U').slice(0,1).toUpperCase())}</span><div><b>${esc(c.display_name||c.username||'Someone')}</b><p>${esc(c.text||'')}</p><small>${esc(when(c.created_at))}</small></div>${c.can_delete?`<button type="button" data-delete-reel-comment="${esc(c.id)}" aria-label="Delete comment">×</button>`:''}</article>`).join('')||'<p class="muted social-empty">No comments yet. Start the conversation.</p>'}</div><form class="social-comment-compose" data-reel-comment-form><input name="text" maxlength="2000" placeholder="Add a comment…" autocomplete="off" required><button class="button primary">Post</button></form>`;const input=body.querySelector('input');if(input)input.focus()}catch(err){body.innerHTML=`<div class="comment-panel"><p class="error">${esc(err.message||'Could not load comments')}</p><button class="button subtle" data-reel-comments-retry>Try again</button></div>`}}
  async function openRepostDialog(reel,card){const dialog=$('#repost-dialog'),body=$('#repost-body');if(!dialog||!body)return;setShareDialogHeader('Share this reel','Choose who can see it in their feed.');state.repostContext={reel,card};body.innerHTML='<div class="comment-loading">Loading devices…</div>';const video=card?.querySelector('video');state.repostResumeVideo=!!video&&!video.paused;if(video)video.pause();if(!dialog.open)dialog.showModal();try{const res=await api(`/api/share/devices?${dqs({})}`),owner=reel.original_shared_by_device_id||reel.original_author?.device_id||reel.shared_by_device_id;const peers=(res.devices||[]).filter(x=>x.device_id!==state.device&&x.device_id!==owner);if(!peers.length){body.innerHTML='<div class="empty">No other devices are available to receive this reel.</div>';return}body.innerHTML=`<form class="repost-form" data-repost-form><label class="repost-label">Recipients</label><div class="repost-recipient-list">${peers.map(d=>`<label class="repost-recipient"><input type="checkbox" name="target_device_ids" value="${esc(d.device_id)}" checked><span class="avatar">${esc((d.display_name||d.device_name||'D').slice(0,1).toUpperCase())}</span><span><b>${esc(d.display_name||d.device_name||'Device')}</b><small>${esc(d.device_name||'Connected device')}</small></span><i></i></label>`).join('')}</div><label class="repost-label" for="repost-caption">Caption</label><textarea id="repost-caption" name="caption" maxlength="2000" rows="3" placeholder="Add a note…">${esc(reel.caption||'')}</textarea><button class="button primary repost-submit" type="submit">Share reel</button></form>`}catch(err){body.innerHTML=`<div class="comment-panel"><p class="error">${esc(err.message||'Could not load devices')}</p></div>`}}
  async function openLibraryShareDialog(){
    const dialog=$('#repost-dialog'),body=$('#repost-body');if(!dialog||!body){showToast('The share dialog is unavailable. Reload the app and try again.');return}
    const selected=[...state.selectedFiles];
    $$('[data-select-path]:checked').forEach(box=>{const file={path:box.dataset.selectPath,source_type:box.dataset.sourceType||'phone',source_key:box.dataset.sourceKey||state.device,size:Number(box.dataset.size||0),modified_time:Number(box.dataset.modified||0)};if(!selected.some(x=>x.path===file.path&&x.source_type===file.source_type&&x.source_key===file.source_key))selected.push(file)});
    if(!selected.length){showToast('Select at least one file first');return}
    state.selectedFiles=selected;
    state.libraryShareContext={items:selected.map(file=>({source_type:file.source_type||'phone',source_key:file.source_key||state.device,relative_path:file.path,size:file.size||0,modified_time:file.modified_time||0}))};
    setShareDialogHeader(`Share ${state.libraryShareContext.items.length} ${state.libraryShareContext.items.length===1?'item':'items'}`,'Choose recipients and add a caption for your post.');
    body.innerHTML='<div class="comment-loading">Loading connected devices…</div>';
    if(!dialog.open)dialog.showModal();
    try{
      const res=await api(`/api/share/devices?${dqs({})}`),peers=(res.devices||[]).filter(d=>d.device_id!==state.device);
      if(!peers.length){body.innerHTML='<div class="empty">No other devices are available to receive this post. Pair another device, then try again.</div>';return}
      body.innerHTML=`<form class="repost-form" data-library-share-form><label class="repost-label">Recipients</label><div class="repost-recipient-list">${peers.map(d=>`<label class="repost-recipient"><input type="checkbox" name="target_device_ids" value="${esc(d.device_id)}" checked><span class="avatar">${esc((d.display_name||d.device_name||'D').slice(0,1).toUpperCase())}</span><span><b>${esc(d.display_name||d.device_name||'Device')}</b><small>${esc(d.device_name||'Connected device')}</small></span><i></i></label>`).join('')}</div><label class="repost-label" for="library-share-caption">Caption</label><textarea id="library-share-caption" name="caption" maxlength="2000" rows="3" placeholder="Add a note for your recipients…"></textarea><button class="button primary repost-submit" type="submit">Share with selected devices</button></form>`;
    }catch(err){body.innerHTML=`<div class="comment-panel"><p class="error">${esc(err.message||'Could not load connected devices')}</p></div>`}
  }
  document.addEventListener('click',e=>{const button=e.target instanceof Element?e.target.closest('[data-action="create-share"]'):null;if(!button)return;e.preventDefault();e.stopPropagation();openLibraryShareDialog().catch(fail)},true);
  document.addEventListener('submit',async e=>{const form=e.target.closest('[data-library-search-form]');if(!form)return;e.preventDefault();const query=form.querySelector('#file-search')?.value.trim()||'',source=state.source,prefix=state.prefix,submit=form.querySelector('[type="submit"]');if(submit){submit.disabled=true;submit.textContent='Searching…'}state.librarySearchQuery=query;try{if(source)await showShared(source,prefix);else await libraryPage()}catch(err){fail(err);if(submit?.isConnected){submit.disabled=false;submit.textContent='Search'}}});
  document.addEventListener('click',async e=>{
    const catBtn=e.target.closest('[data-category]');
    if(catBtn){
      state.libraryCategory=catBtn.dataset.category;
      $$('.category-pill').forEach(b=>b.classList.toggle('active',b.dataset.category===state.libraryCategory));
      const list=$('#library-list');
      if(list)list.innerHTML=renderLibraryFiles(!!state.source);
      return;
    }
    const dlZip=e.target.closest('[data-action="download-selected-zip"]');
    if(dlZip){downloadSelectedZip().catch(fail);return}
    const createPost=e.target.closest('[data-action="create-direct-post"]');
    if(createPost){openDirectPostModal().catch(fail);return}
    const rxTrayToggle=e.target.closest('[data-reaction-tray-toggle]');
    if(rxTrayToggle){
      e.preventDefault();e.stopPropagation();
      const tray=rxTrayToggle.parentElement.querySelector('.reaction-tray');
      $$('.reaction-tray').forEach(t=>{if(t!==tray)t.classList.add('hidden')});
      tray?.classList.toggle('hidden');
      return;
    }
    if(!e.target.closest('.reaction-wrapper')){
      $$('.reaction-tray').forEach(t=>t.classList.add('hidden'));
    }
    const playStory=e.target.closest('[data-action="play-story"]');
    if(playStory){openStoryViewer(state.storyItems);return}
    const storyClose=e.target.closest('[data-story-close]');
    if(storyClose){$('#story-viewer')?.close();return}
    const storyPrev=e.target.closest('[data-story-prev]');
    if(storyPrev){advanceStory(-1);return}
    const storyNext=e.target.closest('[data-story-next]');
    if(storyNext){advanceStory(1);return}
    const storyMute=e.target.closest('[data-story-mute]');
    if(storyMute){
      state.storyMuted=!state.storyMuted;
      const vid=$('#story-media-container video');
      if(vid)vid.muted=state.storyMuted;
      storyMute.textContent=state.storyMuted?'🔇':'🔊';
      return;
    }
    const viewerZoomIn=e.target.closest('[data-viewer-zoom-in]');
    if(viewerZoomIn){applyViewerZoom(state.viewerZoom+0.5);return}
    const viewerZoomOut=e.target.closest('[data-viewer-zoom-out]');
    if(viewerZoomOut){applyViewerZoom(state.viewerZoom-0.5);return}
    const viewerZoomReset=e.target.closest('[data-viewer-zoom-reset]');
    if(viewerZoomReset){applyViewerZoom(1);return}
    const viewerJump=e.target.closest('[data-viewer-jump]');
    if(viewerJump){
      const idx=Number(viewerJump.dataset.viewerJump);
      if(state.viewerItems[idx])openItem(state.viewerItems[idx],state.viewerItems,idx).catch(fail);
      return;
    }
    const viewerShare=e.target.closest('[data-viewer-share]');
    if(viewerShare){
      const current=state.viewerItems[state.viewerIndex];
      if(!current?.path)return;
      state.selectedFiles=[{path:current.path,source_type:current.shared?'shared':'phone',source_key:current.source_id||state.device,size:0,modified_time:0,is_video:!!current.video}];
      $('#viewer')?.close();
      openLibraryShareDialog().catch(fail);
      return;
    }
    const viewerInfo=e.target.closest('[data-viewer-info]');
    if(viewerInfo){toggleViewerMetadata().catch(fail);return}
    const closeMeta=e.target.closest('[data-close-viewer-metadata]');
    if(closeMeta){toggleViewerMetadata().catch(fail);return}
    const dockTgl=e.target.closest('#upload-dock-toggle');
    if(dockTgl){$('#upload-dock-details')?.classList.toggle('hidden');return}
    const dockCls=e.target.closest('#upload-dock-close');
    if(dockCls){state.uploadCancelled=true;$('#upload-dock')?.classList.add('hidden');return}
const clear=e.target.closest('[data-action="clear-search"]');if(clear){state.librarySearchQuery='';const source=state.source,prefix=state.prefix;if(source)await showShared(source,prefix).catch(fail);else await libraryPage().catch(fail)}});
  document.addEventListener('submit',async e=>{const form=e.target.closest('[data-library-share-form]');if(!form)return;e.preventDefault();const targets=[...form.querySelectorAll('[name="target_device_ids"]:checked')].map(x=>x.value);if(!targets.length){showToast('Select at least one recipient');return}const submit=form.querySelector('[type="submit"]');submit.disabled=true;submit.textContent='Sharing…';try{const ctx=state.libraryShareContext;if(!ctx?.items?.length)throw new Error('Your file selection expired. Select the files again.');const res=await api('/api/share/create',{method:'POST',body:{shared_by_device_id:state.device,target_device_ids:targets,caption:form.querySelector('[name="caption"]').value.trim(),items:ctx.items}});const source=state.source,prefix=state.prefix;state.libraryShareContext=null;state.selectedFiles=[];state.selecting=false;$('#repost-dialog').close();showToast(`Shared with ${Number(res.target_count||targets.length)} device${Number(res.target_count||targets.length)===1?'':'s'}`);if(source)await showShared(source,prefix);else await libraryPage()}catch(err){fail(err);if(submit.isConnected){submit.disabled=false;submit.textContent='Share with selected devices'}}});
  document.addEventListener('submit',async e=>{const form=e.target.closest('[data-reel-comment-form]');if(form){e.preventDefault();const ctx=state.reelCommentContext,input=form.querySelector('[name="text"]'),text=input?.value.trim();if(!ctx||!text)return;const button=form.querySelector('button');button.disabled=true;try{await api(`/api/media/${ctx.mediaId}/comments`,{method:'POST',body:{source_id:state.device,text,scope:'reel'}});ctx.reel.comment_count=Number(ctx.reel.comment_count||0)+1;const count=ctx.card?.closest('.reel-unit')?.querySelector('[data-reel-action="comments"] small');if(count)count.textContent=ctx.reel.comment_count||'';$('#reel-comments-subtitle').textContent=`${ctx.reel.comment_count} comments`;await refreshReelComments();showToast('Comment posted')}catch(err){fail(err);button.disabled=false}return}const repost=e.target.closest('[data-repost-form]');if(!repost)return;e.preventDefault();const ctx=state.repostContext,targets=[...repost.querySelectorAll('[name="target_device_ids"]:checked')].map(x=>x.value);if(!ctx||!targets.length){showToast('Select at least one recipient');return}const submit=repost.querySelector('[type="submit"]');submit.disabled=true;try{const res=await api('/api/reels/repost',{method:'POST',body:{device_id:state.device,shared_by_device_id:state.device,share_id:Number(ctx.reel.share_id),target_device_ids:targets,caption:repost.querySelector('[name="caption"]').value.trim()||null}});ctx.reel.user_has_reposted=true;setLocalRepostState(ctx.reel,true);ctx.reel.repost_count=Number(ctx.reel.repost_count||0)+1;const action=ctx.card?.closest('.reel-unit')?.querySelector('[data-reel-action="repost"]');if(action){action.classList.add('active');const small=action.querySelector('small');if(small)small.textContent=ctx.reel.repost_count||''}$('#repost-dialog').close();showToast(`Shared with ${Number(res.target_count||targets.length)} device${Number(res.target_count||targets.length)===1?'':'s'}`)}catch(err){fail(err);submit.disabled=false}});
  document.addEventListener('click',async e=>{if(e.target.closest('[data-reel-comments-retry]')){await refreshReelComments();return}const del=e.target.closest('[data-delete-reel-comment]');if(del){try{await api(`/api/comments/${del.dataset.deleteReelComment}/delete`,{method:'POST',body:{source_id:state.device}});const ctx=state.reelCommentContext;if(ctx){ctx.reel.comment_count=Math.max(0,Number(ctx.reel.comment_count||0)-1);const count=ctx.card?.closest('.reel-unit')?.querySelector('[data-reel-action="comments"] small');if(count)count.textContent=ctx.reel.comment_count||'';$('#reel-comments-subtitle').textContent=`${ctx.reel.comment_count} comments`}await refreshReelComments();return}catch(err){fail(err);return}}const close=e.target.closest('[data-social-close]');if(close){$('#'+close.dataset.socialClose).close()}});
  $('#reel-comments-dialog').addEventListener('close',()=>{const ctx=state.reelCommentContext,video=ctx?.card?.querySelector('video');if(state.commentResumeVideo&&video&&state.page==='reels'){video.play().catch(()=>{})}state.reelCommentContext=null;state.commentResumeVideo=false});
  $('#repost-dialog').addEventListener('close',()=>{const ctx=state.repostContext,video=ctx?.card?.querySelector('video');if(state.repostResumeVideo&&video&&state.page==='reels'){video.play().catch(()=>{})}state.repostContext=null;state.repostResumeVideo=false});
  async function loadComments(mediaId,scope='post',card,{toggle=true}={}){if(!mediaId||!card)return;const host=$(`[data-thread-host="${CSS.escape(String(mediaId))}"]`,card);if(!host)return;if(toggle&&host.classList.contains('open')){host.classList.remove('open');return}host.classList.add('open');host.innerHTML='<div class="comment-loading">Loading comments…</div>';try{const r=await api(`/api/media/${mediaId}/comments?${dqs({scope})}`);const comments=r.comments||[];host.innerHTML=`<div class="comment-panel"><div class="comment-list">${comments.map(c=>`<div class="comment"><span class="avatar">${esc((c.display_name||'U').slice(0,1).toUpperCase())}</span><div><b>${esc(c.display_name||c.username||'Someone')}</b><p>${esc(c.text||'')}</p><small>${esc(when(c.created_at))}</small></div>${c.can_delete?`<button class="comment-delete" data-delete-comment="${esc(c.id)}" title="Delete comment">×</button>`:''}</div>`).join('')||'<p class="muted no-comments">No comments yet. Start the conversation.</p>'}</div><form class="comment-compose" data-comment-form data-media-id="${esc(mediaId)}" data-scope="${esc(scope)}"><input name="text" maxlength="2000" placeholder="Write a comment…" autocomplete="off" required><button class="button primary">Send</button></form></div>`}catch(e){host.innerHTML=`<div class="comment-panel"><p class="error">${esc(e.message)}</p><button class="button subtle" data-comment-retry="${esc(mediaId)}">Try again</button></div>`}}
  document.addEventListener('submit',async e=>{const form=e.target.closest('[data-comment-form]');if(!form)return;e.preventDefault();const input=$('input[name="text"]',form),text=input.value.trim();if(!text)return;const card=form.closest('.feed-post,.reel-card');try{await api(`/api/media/${form.dataset.mediaId}/comments`,{method:'POST',body:{source_id:state.device,text,scope:form.dataset.scope||'post'}});await loadComments(form.dataset.mediaId,form.dataset.scope||'post',card,{toggle:false});const reel=state.reels.find(r=>String(r.media_id)===String(form.dataset.mediaId));if(reel)reel.comment_count=Number(reel.comment_count||0)+1;card.querySelectorAll('[data-comment]').forEach(b=>{const small=b.querySelector('small');if(small&&reel)small.textContent=`${reel.comment_count} comments`;else if(!small&&b.closest('.post-stats'))b.textContent=`${Number(b.textContent.match(/^\d+/)?.[0]||0)+1} comments`});showToast('Comment posted')}catch(err){fail(err)}});
  document.addEventListener('click',e=>{const retry=e.target.closest('[data-comment-retry]');if(!retry)return;e.preventDefault();e.stopImmediatePropagation();const card=retry.closest('.feed-post,.reel-card');void loadComments(retry.dataset.commentRetry,'post',card,{toggle:false})});
  document.addEventListener('click',async e=>{const del=e.target.closest('[data-delete-comment]');if(del){e.preventDefault();e.stopImmediatePropagation();if(!confirm('Delete this comment?'))return;try{await api(`/api/comments/${del.dataset.deleteComment}/delete`,{method:'POST',body:{source_id:state.device}});const card=del.closest('.feed-post,.reel-card');const mediaId=card?.dataset.postId||card?.dataset.mediaId;if(mediaId)await loadComments(mediaId,card.classList.contains('reel-card')?'reel':'post',card,{toggle:false})}catch(err){fail(err)}return}const play=e.target.closest('[data-play-toggle]')||(e.target.closest('video[data-video-src]')?e.target.closest('video[data-video-src]'):null);if(play){e.preventDefault();e.stopImmediatePropagation();const card=play.closest('.reel-card'),video=play.tagName==='VIDEO'?play:$('video',card);if(play.tagName==='VIDEO'&&isReelClickSuppressed(card))return;if(card?.classList.contains('speed-menu-open')){closeReelSpeedMenu();revealReelControls(card);return}if(video.paused){card.classList.remove('user-paused');if(!video.src){video.src=video.dataset.videoSrc;video.load()}document.querySelectorAll('.reel-card video').forEach(other=>{if(other!==video){other.pause();other.closest('.reel-card')?.classList.remove('is-playing')}});state.activeVideo=video;video.muted=state.reelMuted;applyReelPlaybackRate(video,effectiveReelRateForVideo(video));video.play().then(()=>card.classList.add('is-playing')).catch(()=>card.classList.add('needs-tap'))}else{card.classList.add('user-paused');video.pause()}return}const like=e.target.closest('[data-reaction]');if(like){e.preventDefault();e.stopImmediatePropagation();const mediaId=like.dataset.reaction;if(!mediaId)return;const emoji=like.dataset.emoji||'❤️';const tray=like.closest('.reaction-tray')||document.querySelector(`[data-reaction-tray="${CSS.escape(String(mediaId))}"]`);if(tray)tray.classList.add('hidden');try{const res=await api(`/api/media/${mediaId}/react`,{method:'POST',body:{source_id:state.device,emoji,scope:'post'}});const counts=res.counts||{},userRx=res.user_reactions||[],myEmoji=userRx[0]||'';const post=like.closest('.feed-post')||document.querySelector(`[data-post-id="${CSS.escape(String(mediaId))}"]`);if(post){const rxBtn=post.querySelector('[data-reaction-tray-toggle]');if(rxBtn){rxBtn.classList.toggle('active',!!myEmoji);rxBtn.innerHTML=`${myEmoji?`<span class="post-active-emoji">${myEmoji}</span>`:'<svg class="post-action-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 10.3c0 5.5-8.8 10.7-8.8 10.7S3.2 15.8 3.2 10.3A4.3 4.3 0 0 1 12 8a4.3 4.3 0 0 1 8.8 2.3z"/></svg>'} <span>React</span>`}const pillsWrap=post.querySelector('.post-rx-pills');if(pillsWrap){pillsWrap.innerHTML=Object.entries(counts).filter(([_,c])=>Number(c)>0).map(([em,c])=>`<span class="post-reaction-pill ${userRx.includes(em)?'active':''}" data-reaction="${esc(mediaId)}" data-emoji="${esc(em)}" title="${userRx.includes(em)?'Remove reaction':'React with '+em}">${em} ${c}</span>`).join('')}const postTray=post.querySelector('.reaction-tray');if(postTray){postTray.querySelectorAll('.reaction-tray-emoji').forEach(btn=>{btn.classList.toggle('active',userRx.includes(btn.dataset.emoji))})}}}catch(err){fail(err)}return}const comment=e.target.closest('[data-comment]');if(comment){e.preventDefault();e.stopImmediatePropagation();const card=comment.closest('.feed-post,.reel-card');const mediaId=comment.dataset.comment||card?.dataset.mediaId;if(mediaId)await loadComments(mediaId,card?.classList.contains('reel-card')?'reel':'post',card);return}const action=e.target.closest('[data-reel-action]');if(action){e.preventDefault();e.stopImmediatePropagation();const unit=action.closest('.reel-unit'),card=unit?.querySelector('.reel-card'),idx=Number(card?.dataset.reelCard),r=state.reels[idx];if(!r)return;try{if(action.dataset.reelAction==='history-remove'){await api(`/api/reels/history/${encodeURIComponent(r.reel_id||r.share_id)}?${dqs({share_id:r.share_id})}`,{method:'DELETE'});removeReelFromCurrentShelf(r,card);showToast('Removed from watch history');return}if(action.dataset.reelAction==='comments'){if(r.media_id)await openReelComments(r,card);else showToast('Comments are unavailable for this reel');return}if(action.dataset.reelAction==='like'){if(!r.media_id)return;const res=await api(`/api/media/${r.media_id}/react`,{method:'POST',body:{source_id:state.device,emoji:'❤️',scope:'reel'}});r.user_reactions=res.user_reactions||[];r.reaction_counts=res.counts||{};const active=r.user_reactions.includes('❤️'),count=Object.values(r.reaction_counts).reduce((n,x)=>n+Number(x||0),0);action.classList.toggle('active',active);action.querySelector('.reel-icon').innerHTML=reelActionIcon('like',active);action.querySelector('[data-reel-like-count]').textContent=count||'';if(state.reelShelf==='liked'&&!active)removeReelFromCurrentShelf(r,card);return}if(action.dataset.reelAction==='save'){const res=await api('/api/reels/save',{method:'POST',body:{device_id:state.device,reel_id:String(r.reel_id||r.share_id),share_id:Number(r.share_id),media_id:r.media_id??null}});r.is_saved=!!res.saved;action.classList.toggle('active',r.is_saved);action.querySelector('.reel-icon').innerHTML=reelActionIcon('save',r.is_saved);action.title=r.is_saved?'Remove from saved reels':'Save reel';action.setAttribute('aria-label',action.title);action.setAttribute('aria-pressed',String(r.is_saved));showToast(r.is_saved?'Saved to your reels':'Removed from saved reels');if(state.reelShelf==='saved'&&!r.is_saved)removeReelFromCurrentShelf(r,card);return}if(action.dataset.reelAction==='repost'){if(!reelIsReposted(r)&&(r.original_shared_by_device_id===state.device||r.original_author?.device_id===state.device||r.shared_by_device_id===state.device)){showToast('You cannot repost your own reel');return}if(reelIsReposted(r)){const res=await api('/api/reels/repost/cancel',{method:'POST',body:{device_id:state.device,share_id:Number(r.share_id)}});if(res.ok){r.user_has_reposted=false;setLocalRepostState(r,false);r.repost_count=Math.max(0,Number(r.repost_count||0)-1);action.classList.remove('active');action.querySelector('small').textContent=r.repost_count||'';showToast('Repost removed');if(state.reelShelf==='reposts')removeReelFromCurrentShelf(r,card)}return}await openRepostDialog(r,card)}}catch(err){fail(err)}return}},true);
  document.addEventListener('click',async e=>{const a=e.target.closest('[data-page]');if(a){e.preventDefault();setPage(a.dataset.page);return}const go=e.target.closest('[data-go]');if(go){setPage(go.dataset.go);return}const mem=e.target.closest('[data-memory]');if(mem){state.memoryMode=mem.dataset.memory;await renderPage();return}const src=e.target.closest('.source-tabs [data-source]');if(src){state.librarySearchQuery='';state.libraryMissingOnly=false;state.selectedFiles=[];state.selecting=false;await showShared(src.dataset.source).catch(fail);return}const folder=e.target.closest('[data-folder]');if(folder){const name=folder.dataset.folder.replace(/\\/g,'/');state.prefix=[state.prefix,name].filter(Boolean).join('/');await libraryPage().catch(fail);return}const pref=e.target.closest('[data-prefix]');if(pref){state.prefix=pref.dataset.prefix;state.librarySearchQuery='';await libraryPage().catch(fail);return}if(e.target.closest('[data-libtab]')){state.source='';state.prefix='';state.librarySearchQuery='';state.selectedFiles=[];state.selecting=false;await libraryPage().catch(fail);return}if(e.target.closest('[data-select-path]'))return;const card=e.target.closest('[data-open-item]');if(card){if(state.selecting)return;try{const item=JSON.parse(card.dataset.openItem);let gallery=state.galleries.get(card.dataset.galleryId);if(!gallery){const group=card.closest('.grid');gallery=group?[...group.querySelectorAll('[data-open-item]')].map(x=>{try{return JSON.parse(x.dataset.openItem)}catch{return null}}).filter(Boolean):[item]}const index=card.dataset.galleryIndex!==undefined?Number(card.dataset.galleryIndex):Math.max(0,[...gallery].findIndex(x=>x.path===item.path&&x.source_id===item.source_id));await openItem(item,gallery.length?gallery:[item],index)}catch(err){fail(err)}return}const first=e.target.closest('[data-open-first]');if(first){try{await openItem(JSON.parse(first.dataset.openFirst))}catch(err){fail(err)}return}const action=e.target.closest('[data-action]')?.dataset.action;if(action==='reload'){await refresh().catch(fail)}else if(action==='reindex'){await api(`/api/memories/reindex?${dqs({})}`,{method:'POST'}).then(()=>showToast('Memory index refreshed')).catch(fail)}else if(action==='roulette'){await loadNextRouletteMemory(e.target.closest('[data-action="roulette"]'))}else if(action==='recluster'){await api(`/api/trips/recluster?${dqs({})}`,{method:'POST'}).then(()=>showToast('Trip clustering started')).catch(fail)}else if(action==='search-files'){const q=$('#file-search')?.value||'';const r=await api(`/api/files/search?${dqs({q,limit:100})}`).catch(fail);if(r)$('#library-list').innerHTML=galleryCards(r.files||[],{select:state.selecting})}else if(action==='toggle-select'){state.selecting=!state.selecting;state.lastSelectedIndex=-1;if(!state.selecting)state.selectedFiles=[];const source=state.source,prefix=state.prefix;if(source)await showShared(source,prefix).catch(fail);else await libraryPage().catch(fail)}else if(action==='toggle-missing-disk'){if(!state.source){const btn=e.target.closest('[data-action="toggle-missing-disk"]');if(btn)btn.disabled=true;state.libraryMissingOnly=!state.libraryMissingOnly;state.selectedFiles=[];state.selectedFolders.clear();state.excludedFolders.clear();state.lastSelectedIndex=-1;state.libraryExpanded.clear();try{await libraryPage()}catch(err){if(btn?.isConnected)btn.disabled=false;fail(err)}}}else if(action==='select-all-missing'){if(!state.source&&state.libraryMissingOnly){state.selecting=true;state.libraryTreeOpen=true;const filtered=getFilteredLibraryFiles();const sourceKey=state.device;const keys=new Set(state.selectedFiles.map(x=>`${x.source_type}|${x.source_key}|${x.path}`));for(const f of filtered){const p=f.relative_path||f.path||'';const id=`phone|${sourceKey}|${p}`;if(p&&!keys.has(id)){state.selectedFiles.push({path:p,source_type:'phone',source_key:sourceKey,size:Number(f.size||0),modified_time:Number(f.modified_time||0),is_video:isVideo(f)||!!f.is_video});keys.add(id)}}await libraryPage().catch(fail)}}else if(action==='remove-selected-files'){await manageSelectedPhoneFiles(false)}else if(action==='delete-selected-files'){await manageSelectedPhoneFiles(true)}else if(action==='select-all-visible'){const filtered=getFilteredLibraryFiles();const sourceType=state.source?'shared':'phone',sourceKey=state.source||state.device;const selectedKeys=new Set(state.selectedFiles.map(x=>`${x.source_type}|${x.source_key}|${x.path}`));const targetItems=filtered.map(f=>({path:f.relative_path||f.path||'',source_type:sourceType,source_key:sourceKey,size:Number(f.size||0),modified_time:Number(f.modified_time||0),is_video:isVideo(f)||!!f.is_video})).filter(f=>f.path);const allSelected=targetItems.length>0&&targetItems.every(f=>selectedKeys.has(`${f.source_type}|${f.source_key}|${f.path}`));if(allSelected){const drop=new Set(targetItems.map(f=>`${f.source_type}|${f.source_key}|${f.path}`));state.selectedFiles=state.selectedFiles.filter(x=>!drop.has(`${x.source_type}|${x.source_key}|${x.path}`));drop.forEach(k=>selectedKeys.delete(k))}else{for(const item of targetItems){const id=`${item.source_type}|${item.source_key}|${item.path}`;if(!selectedKeys.has(id)){state.selectedFiles.push(item);selectedKeys.add(id)}}} $$('[data-select-path]').forEach(box=>{const id=`${box.dataset.sourceType||'phone'}|${box.dataset.sourceKey||state.device}|${box.dataset.selectPath}`;box.checked=selectedKeys.has(id)});syncFolderSelectionCheckboxes();refreshSelectionActions()}else if(action==='open-rewind-for-year'){const yr=Number(e.target.closest('[data-action]')?.dataset.year||new Date().getFullYear());state.rewindYear=yr;state.rewindMonth='';state.memoryMode='rewind';await memoriesPage().catch(fail)}else if(action==='save-username'){const username=$('#username').value.trim();await api(`/api/devices/${encodeURIComponent(state.device)}/username`,{method:'POST',body:{username}}).then(()=>showToast('Device name updated')).catch(fail)}else if(action==='share-from-library'){setPage('library')}});
  document.addEventListener('click',e=>{const fs=e.target.closest('[data-viewer-fullscreen]');if(fs){const viewer=$('#viewer'),active=document.fullscreenElement===viewer||viewer.classList.contains('photo-fullscreen');if(active){if(document.fullscreenElement===viewer)document.exitFullscreen?.();viewer.classList.remove('photo-fullscreen')}else{const fallback=()=>{viewer.classList.add('photo-fullscreen');fs.textContent='⤢';fs.setAttribute('aria-label','Exit photo fullscreen');fs.title='Exit fullscreen'};if(viewer.requestFullscreen)viewer.requestFullscreen().catch(fallback);else fallback()}return}const close=e.target.closest('[data-close]');if(close)$('#viewer').close();const option=e.target.closest('[data-quiz-option]');if(option){if(state.quizAnswered)return;const quiz=option.closest('.quiz-memory');if(!quiz)return;const correct=option.textContent.trim()===quiz.dataset.answer;state.quizAnswered=true;if(correct)state.quizScore++;quiz.querySelectorAll('[data-quiz-option]').forEach(button=>{button.disabled=true;if(button.textContent.trim()===quiz.dataset.answer)button.classList.add('correct')});if(!correct)option.classList.add('wrong');const feedback=$('.quiz-feedback',quiz);if(feedback){feedback.textContent=correct?'That’s right!':`Not quite — the correct year is ${quiz.dataset.answer}.`;feedback.classList.toggle('is-correct',correct);feedback.classList.toggle('is-wrong',!correct)}$('[data-quiz-next]',quiz)?.classList.remove('hidden');return}if(e.target.closest('[data-quiz-next]')){state.quizIndex++;state.quizAnswered=false;const host=$('.memories-body');if(host)host.innerHTML=renderMemoryQuiz();return}});
  document.addEventListener('click',e=>{const control=e.target.closest('[data-memory-load]');if(!control)return;if(control.dataset.memoryLoad==='days'){state.recentDaysLimit=Math.min((state.recentMemoryDays||[]).length,state.recentDaysLimit+3)}else if(control.dataset.memoryLoad==='items'){state.recentExpandedDays.add(Number(control.dataset.memoryDay))}const host=$('.memories-body');if(host)host.innerHTML=renderRecentMemoryDays()});
  document.addEventListener('click',async e=>{
    const control=e.target.closest('[data-flashback-nav]');if(!control||state.page!=='memories'||state.memoryMode!=='flashback')return;
    if(control.dataset.flashbackNav==='previous'){
      if(state.flashbackIndex>0&&!state.flashbackLoading){state.flashbackIndex--;state.flashbackError='';const host=$('.memories-body');if(host)host.innerHTML=renderFlashback()}
      return;
    }
    if(state.flashbackLoading)return;
    if(state.flashbackIndex<state.flashbackItems.length-1){state.flashbackIndex++;state.flashbackError='';const host=$('.memories-body');if(host)host.innerHTML=renderFlashback();return}
    state.flashbackLoading=true;state.flashbackError='';let host=$('.memories-body');if(host)host.innerHTML=renderFlashback();
    try{
      const params={local_date:new Date().toLocaleDateString('en-CA'),tz_offset_minutes:new Date().getTimezoneOffset()};
      const key=item=>`${item.source_type||''}|${item.source_id||''}|${item.relative_path||''}`;
      let next=null;
      for(let attempt=0;attempt<3;attempt++){
        const candidate=await api(`/api/memories/flashback?${dqs(params)}`);
        if(candidate?.relative_path&&!state.flashbackItems.some(item=>key(item)===key(candidate))){next=candidate;break}
      }
      if(next){state.flashbackItems.push(next);state.flashbackIndex=state.flashbackItems.length-1}
      else state.flashbackError='No different flashback is available right now. Try again in a moment.';
    }catch(err){state.flashbackError=err.message||'Could not load another flashback.'}
    finally{state.flashbackLoading=false;host=$('.memories-body');if(host&&state.page==='memories'&&state.memoryMode==='flashback')host.innerHTML=renderFlashback()}
  });
  document.addEventListener('click',e=>{if(!e.target.closest('[data-action="quiz-restart"]'))return;state.quizIndex=0;state.quizScore=0;state.quizAnswered=false;renderPage().catch(fail)});
  document.addEventListener('click',e=>{const trip=e.target.closest('[data-trip]');if(trip){api(`/api/trips/${encodeURIComponent(trip.dataset.trip)}/media?${dqs({})}`).then(r=>{const xs=r.items||r.media||r.files||[];content.innerHTML=`${heading('Trip memories','Photos from this trip.','<button class="button subtle" data-go="trips">← Trips</button>')}${galleryCards(xs)}`}).catch(fail)}const place=e.target.closest('[data-place]');if(place){api(`/api/memories/places/${encodeURIComponent(place.dataset.place)}?${dqs({})}`).then(r=>{const xs=extractItems(r);const backBtn=state.page==='memories'?'<button class="button subtle" data-memory="places">← Places</button>':'<button class="button subtle" data-go="trips">← Trips</button>';content.innerHTML=`${heading('Place memories','Photos captured around this place.',backBtn)}${galleryCards(xs)}`}).catch(fail)}});
  document.addEventListener('click',e=>{if(e.target.closest('[data-open-drive-folder]')){openDriveFolderDialog();return}if(e.target.closest('[data-drive-folder-close]'))$('#drive-folder-dialog')?.close()});
  $('#drive-folder-form')?.addEventListener('submit',submitDriveFolder);
  document.addEventListener('click',e=>{const openReels=e.target.closest('[data-feed-post-open-reels]');if(openReels){if(!state.feedPostVideos.length)return;state.reelAutoScroll=true;state.reelAuthorFilter=null;state.reelCaptionFilter=null;state.customReels=state.feedPostVideos.map((file,index)=>({feed_post_reel:true,share_id:file.share_id||null,reel_id:`post-video-${index}`,relative_path:file.path,path:file.path,source_id:file.source_id||'',source_type:file.source_type||'',shared:!!file.shared,is_video:true,caption:file.caption||'',shared_by:file.shared_by||file.display_name||'Shared moment',display_name:file.display_name||file.shared_by||'Shared moment',shared_by_device_id:file.shared_by_device_id||'',media_id:file.media_id||'',user_reactions:file.user_reactions||[],reaction_counts:file.reaction_counts||{},comment_count:Number(file.comment_count||0),repost_count:Number(file.repost_count||0),is_saved:!!file.is_saved,user_has_reposted:!!file.user_has_reposted}));state.reelShelf='feed';$('#feed-post-files-dialog')?.close();setPage('reels');return}const trigger=e.target.closest('[data-open-post-files]');if(trigger){e.preventDefault();openFeedPostFiles(trigger.dataset.openPostFiles,trigger.dataset.postFilesTitle||'Post files');return}if(e.target.closest('[data-feed-post-files-close]'))$('#feed-post-files-dialog')?.close()});
  document.addEventListener('click',async e=>{const sharedToggle=e.target.closest('[data-shared-tree-toggle]');if(sharedToggle){const path=sharedToggle.dataset.sharedTreeToggle,key=`${state.source}|${path}`;if(state.sharedExpanded.has(key))state.sharedExpanded.delete(key);else{state.sharedExpanded.add(key);if(!state.sharedBrowseCache.has(key)){try{state.sharedBrowseCache.set(key,await api(`/api/shared/${encodeURIComponent(state.source)}/browse?${dqs({prefix:path})}`))}catch(err){fail(err);return}}}await showShared(state.source,state.prefix).catch(fail);return}const sharedPrefix=e.target.closest('[data-shared-prefix]');if(sharedPrefix){state.librarySearchQuery='';await showShared(state.source,sharedPrefix.dataset.sharedPrefix).catch(fail);return}const toggle=e.target.closest('[data-tree-toggle]');if(toggle){e.preventDefault();e.stopPropagation();const path=toggle.dataset.treeToggle,cacheKey=libraryCacheKey(path);if(state.libraryExpanded.has(path))state.libraryExpanded.delete(path);else{state.libraryExpanded.add(path);if(!state.libraryBrowseCache.has(cacheKey)){try{state.libraryBrowseCache.set(cacheKey,await api(`/api/files/browse?${dqs({prefix:path,missing_only:state.libraryMissingOnly?1:undefined})}`))}catch(err){fail(err);return}}}await libraryPage().catch(fail);return}const album=e.target.closest('[data-open-album]');if(album){try{const items=JSON.parse(album.dataset.openAlbum),index=Number(album.dataset.albumIndex)||0;await openItem(items[index],items,index)}catch(err){fail(err)}return}const move=e.target.closest('[data-viewer-move]');if(move&&state.viewerItems.length>1){const index=(state.viewerIndex+Number(move.dataset.viewerMove)+state.viewerItems.length)%state.viewerItems.length;await openItem(state.viewerItems[index],state.viewerItems,index);return}if(e.target.closest('[data-action="library-more"]')){state.libraryFileLimit+=72;const list=$('#library-list');if(list)list.innerHTML=renderLibraryFiles(!!state.source);$$('[data-select-path]').forEach(box=>box.checked=state.selectedFiles.some(x=>x.path===box.dataset.selectPath&&x.source_type===(box.dataset.sourceType||'phone')&&x.source_key===(box.dataset.sourceKey||state.device)));}});
  document.addEventListener('click',async e=>{const open=e.target.closest('[data-reel-library-open]');if(open){openReelLibraryAt(Number(open.dataset.reelLibraryOpen));return}const close=e.target.closest('[data-reel-library-close]');if(close){$('#reel-library-viewer')?.close();return}const move=e.target.closest('[data-reel-library-move]');if(move){moveReelLibrary(Number(move.dataset.reelLibraryMove));return}const remove=e.target.closest('[data-reel-history-grid-remove]');if(remove){const reel=state.reels[Number(remove.dataset.reelHistoryGridRemove)];if(!reel)return;remove.disabled=true;try{await api(`/api/reels/history/${encodeURIComponent(reel.reel_id||reel.share_id)}?${dqs({share_id:reel.share_id})}`,{method:'DELETE'});removeReelFromCurrentShelf(reel);showToast('Removed from watch history')}catch(err){remove.disabled=false;fail(err)}}});
  $('#reel-library-viewer')?.addEventListener('close',()=>{stopReelPlayback();$('#reel-library-player').innerHTML='';state.reelLibraryIndex=-1;state.reelAdvancePending=false});
  document.addEventListener('input',e=>{if(e.target.id!=='feed-search')return;state.feedSearchQuery=e.target.value;renderFeedResults()});
  document.addEventListener('click',e=>{if(e.target.closest('[data-feed-search-clear]')||e.target.closest('#feed-search-clear')){state.feedSearchQuery='';const input=$('#feed-search');if(input)input.value='';renderFeedResults();input?.focus();return}const toggle=e.target.closest('[data-feed-sort-toggle]');if(toggle){state.feedSortMenuOpen=!state.feedSortMenuOpen;$('#feed-sort-menu')?.classList.toggle('hidden',!state.feedSortMenuOpen);toggle.classList.toggle('active',state.feedSortMenuOpen);toggle.setAttribute('aria-expanded',String(state.feedSortMenuOpen));return}const option=e.target.closest('[data-feed-sort-field]');if(option){const field=option.dataset.feedSortField;if(state.feedSortField===field)state.feedSortDir=state.feedSortDir==='asc'?'desc':'asc';else{state.feedSortField=field;state.feedSortDir=field==='date'?'desc':'asc'}localStorage.setItem('pb_feed_sort_field',state.feedSortField);localStorage.setItem('pb_feed_sort_dir',state.feedSortDir);state.feedSortMenuOpen=false;renderFeedContent();return}if(state.feedSortMenuOpen&&!e.target.closest('.feed-search-filter')){state.feedSortMenuOpen=false;$('#feed-sort-menu')?.classList.add('hidden');$('[data-feed-sort-toggle]')?.setAttribute('aria-expanded','false')}});
  document.addEventListener('click',e=>{const feedAuthor=e.target.closest('[data-feed-device-filter]');if(feedAuthor){const id=feedAuthor.dataset.feedDeviceFilter;if(!id)return;e.preventDefault();state.feedDeviceFilter={id,name:feedAuthor.dataset.feedDeviceName||'this device'};if(state.page!=='feed'){state.feedItems=[];setPage('feed')}else renderFeedContent();return}if(e.target.closest('[data-feed-device-clear]')){state.feedDeviceFilter=null;renderFeedContent();return}const reelAuthor=e.target.closest('[data-reel-author-filter]');if(reelAuthor){const id=reelAuthor.dataset.reelAuthorFilter;if(!id)return;e.preventDefault();state.reelAuthorFilter={id,name:reelAuthor.dataset.reelAuthorName||'this device'};state.reelCaptionFilter=null;if($('#reel-library-viewer')?.open)$('#reel-library-viewer').close();if(state.reelShelf!=='feed'){state.reelShelf='feed'}renderReelFeed();$('#reels-feed')?.scrollTo({top:0});return}if(e.target.closest('[data-reel-author-clear]')){state.reelAuthorFilter=null;renderReelFeed();return}const reelCaption=e.target.closest('[data-reel-caption-filter]');if(reelCaption){e.preventDefault();const raw=reelCaption.dataset.reelCaptionFilter||'';const isEmpty=reelCaption.dataset.reelCaptionEmpty==='1'||!raw.trim();const label=isEmpty?'No caption':raw.trim();state.reelCaptionFilter={caption:raw.trim(),is_empty:isEmpty,label};state.reelAuthorFilter=null;if($('#reel-library-viewer')?.open)$('#reel-library-viewer').close();if(state.reelShelf!=='feed'){state.reelShelf='feed'}renderReelFeed();$('#reels-feed')?.scrollTo({top:0});return}if(e.target.closest('[data-reel-caption-clear]')){state.reelCaptionFilter=null;renderReelFeed();return}if(e.target.closest('[data-reel-filter-clear-all]')){state.reelAuthorFilter=null;state.reelCaptionFilter=null;renderReelFeed();return}});
  document.addEventListener('click',e=>{const trigger=e.target.closest('[data-reel-section-trigger],[data-reel-shelf-trigger]');if(trigger){const menu=trigger.hasAttribute('data-reel-section-trigger')?$('#reel-section-menu'):$('#reel-shelf-menu');const wasOpen=!menu?.classList.contains('hidden');$('#reel-section-menu')?.classList.add('hidden');$('#reel-shelf-menu')?.classList.add('hidden');menu?.classList.toggle('hidden',wasOpen);trigger.setAttribute('aria-expanded',String(!wasOpen));return}const source=e.target.closest('[data-reel-section]');if(source){state.reelSection=source.dataset.reelSection||'for-you';state.reelAuthorFilter=null;state.reelCaptionFilter=null;state.reelShelf='feed';state.reelSaved=false;state.reelAdvancePending=false;localStorage.setItem('pb_reel_section',state.reelSection);reelsPage('feed',Math.max(Date.now(),state.reelSeed+1)).catch(fail);return}const shelf=e.target.closest('[data-reel-shelf]');if(shelf){state.reelAuthorFilter=null;state.reelCaptionFilter=null;reelsPage(shelf.dataset.reelShelf||'saved').catch(fail);return}if(!e.target.closest('.reel-section-picker,.reel-shelf-picker')){$('#reel-section-menu')?.classList.add('hidden');$('#reel-shelf-menu')?.classList.add('hidden')}});
  document.addEventListener('click',e=>{const videoSpeedOpt=e.target.closest('[data-video-speed]');if(videoSpeedOpt){e.preventDefault();e.stopPropagation();setVideoPlaybackRate(Number(videoSpeedOpt.dataset.videoSpeed));closeVideoSpeedMenus();return}const videoSpeedToggle=e.target.closest('[data-video-speed-toggle]');if(videoSpeedToggle){e.preventDefault();e.stopPropagation();const picker=videoSpeedToggle.closest('.video-speed-picker'),menu=picker?.querySelector('.video-speed-menu'),willOpen=menu?.classList.contains('hidden');closeVideoSpeedMenus();if(willOpen&&menu){if(!menu.innerHTML)syncVideoSpeedControls(state.videoPlaybackRate);menu.classList.remove('hidden');picker.classList.add('is-open');videoSpeedToggle.setAttribute('aria-expanded','true')}return}if(!e.target.closest('.video-speed-picker'))closeVideoSpeedMenus();const speedOpt=e.target.closest('[data-reel-speed]');if(speedOpt){e.preventDefault();e.stopPropagation();const card=speedOpt.closest('.reel-card');setReelPlaybackRate(Number(speedOpt.dataset.reelSpeed));closeReelSpeedMenu();if(card)revealReelControls(card);return}if(!e.target.closest('.reel-speed-picker'))closeReelSpeedMenu();const refresh=e.target.closest('[data-reel-refresh]');if(refresh){refresh.disabled=true;const seed=Math.max(Date.now(),state.reelSeed+1);reelsPage(state.reelShelf,seed).then(()=>showToast('Reels refreshed')).catch(err=>{if(refresh.isConnected)refresh.disabled=false;fail(err)});return}const control=e.target.closest('[data-reel-control]');if(!control)return;const card=control.closest('.reel-card'),video=card?.querySelector('video');if(!video)return;const action=control.dataset.reelControl;if(action==='auto-scroll'){state.reelAutoScroll=!state.reelAutoScroll;state.reelAdvancePending=false;localStorage.setItem('pb_reel_auto_scroll',String(state.reelAutoScroll));document.querySelectorAll('[data-reel-control=auto-scroll]').forEach(b=>{const label=`Auto-scroll reels ${state.reelAutoScroll?'on':'off'}`;b.classList.toggle('active',state.reelAutoScroll);b.setAttribute('aria-pressed',String(state.reelAutoScroll));b.setAttribute('aria-label',label);b.title=label});document.querySelectorAll('.reel-card video').forEach(v=>{v.loop=!state.reelAutoScroll});return}else if(action==='speed'){const picker=control.closest('.reel-speed-picker'),menu=picker?.querySelector('.reel-speed-menu'),willOpen=menu?.classList.contains('hidden');closeReelSpeedMenu();if(willOpen&&menu){menu.classList.remove('hidden');card.classList.add('speed-menu-open','controls-visible');control.setAttribute('aria-expanded','true')}else{revealReelControls(card)}return}else if(action==='toggle'){if(video.paused){card.classList.remove('user-paused');state.activeVideo=video;video.muted=state.reelMuted;applyReelPlaybackRate(video,effectiveReelRateForVideo(video));if(!video.src){video.src=video.dataset.videoSrc;video.load()}video.play().catch(()=>card.classList.add('needs-tap'))}else{card.classList.add('user-paused');video.pause()}}else if(action==='mute'){video.muted=!video.muted;state.reelMuted=video.muted;localStorage.setItem('pb_reel_muted',String(video.muted));syncReelMuteControl(card,video.muted)}else if(action==='fullscreen'){if(document.fullscreenElement){document.exitFullscreen?.()}else if(card.requestFullscreen){card.requestFullscreen().catch(()=>{})}else if(video.webkitEnterFullscreen){video.webkitEnterFullscreen()}}});
  document.addEventListener('input',e=>{const seek=e.target.closest('[data-reel-seek]');if(!seek)return;const video=seek.closest('.reel-card')?.querySelector('video');if(video&&Number.isFinite(video.duration)&&video.duration>0)video.currentTime=video.duration*(Number(seek.value)/1000)});
  $('#key-visibility-toggle')?.addEventListener('click',()=>{const input=$('#key'),button=$('#key-visibility-toggle');if(!input||!button)return;const visible=input.type==='password';input.type=visible?'text':'password';const label=visible?'Hide API key':'Show API key';button.setAttribute('aria-label',label);button.setAttribute('aria-pressed',String(visible));button.title=label;const eye=$('.password-eye-icon',button);if(eye)eye.innerHTML=visible?'<path d="m3 3 18 18M10.6 6.2A10.5 10.5 0 0 1 12 6c6.1 0 9.5 6 9.5 6a16 16 0 0 1-3.1 3.7M6.2 6.3C3.8 7.9 2.5 12 2.5 12s3.4 6 9.5 6a10.5 10.5 0 0 0 3.3-.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>':'<path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.7"/>';input.focus({preventScroll:true});const cursor=input.value.length;input.setSelectionRange(cursor,cursor)});
  $('#login-form').addEventListener('submit',async e=>{e.preventDefault();state.webAccountDevice='';localStorage.removeItem('pb_web_session_device_id');state.key=$('#key').value.trim();try{await api('/api/devices');localStorage.setItem('pb_api_key',state.key);localStorage.removeItem('pb_web_session_token');localStorage.removeItem('pb_web_signed_out');$('#login-error').textContent='';await init()}catch(err){$('#login-error').textContent=err.message}});
  $('#device-select').addEventListener('change',async e=>{state.device=e.target.value;localStorage.setItem('pb_selected_device',state.device);state.prefix='';state.selectedFiles=[];state.selectedFolders.clear();state.excludedFolders.clear();state.lastSelectedIndex=-1;state.libraryBrowseCache.clear();state.libraryExpanded.clear();syncDeviceTitle();if($('#avatar'))$('#avatar').textContent=(device().username||device().device_name||'Y').slice(0,1).toUpperCase();await renderPage().catch(fail)});
  document.addEventListener('change',e=>{
    if(e.target.id==='settings-device'){state.device=e.target.value;localStorage.setItem('pb_selected_device',state.device);state.prefix='';state.selectedFiles=[];state.selectedFolders.clear();state.excludedFolders.clear();state.lastSelectedIndex=-1;state.libraryBrowseCache.clear();state.libraryExpanded.clear();$('#device-select').value=state.device;syncDeviceTitle();renderPage().catch(fail)}
    else if(e.target.id==='settings-theme'){const theme=['light','dark','system'].includes(e.target.value)?e.target.value:'dark';localStorage.setItem('pb_theme',theme);applyTheme(theme)}
    else if(e.target.id==='library-view'){state.libraryView=e.target.value;localStorage.setItem('pb_lib_view',state.libraryView);const list=$('#library-list');if(list)list.innerHTML=renderLibraryFiles(!!state.source)}
    else if(e.target.id==='library-sort'){state.librarySort=e.target.value;localStorage.setItem('pb_lib_sort',state.librarySort);const list=$('#library-list');if(list)list.innerHTML=renderLibraryFiles(!!state.source)}
    else if(e.target.id==='wrapped-year-select'){state.wrappedYear=Number(e.target.value)||new Date().getFullYear();memoriesPage().catch(fail)}
    else if(e.target.id==='rewind-year'){state.rewindYear=Number(e.target.value)||new Date().getFullYear();loadRewindStatus().catch(fail)}
    else if(e.target.id==='rewind-month'){state.rewindMonth=e.target.value;loadRewindStatus().catch(fail)}
  });
  document.addEventListener('click',e=>{if((e.target.closest('[data-action="toggle-select"]')&&state.selecting)||e.target.closest('.source-tabs [data-source]')||e.target.closest('.source-tabs [data-libtab]'))state.selectedFolders.clear()},true);
  document.addEventListener('click',e=>{
    if(!state.selecting)return;
    const card=e.target.closest('.media-card[data-open-item]');
    if(!card||e.target.closest('[data-select-path]'))return;
    const box=card.querySelector('[data-select-path]');
    if(!box)return;
    e.preventDefault();e.stopImmediatePropagation();
    const allBoxes=$$('[data-select-path]');
    const idx=allBoxes.indexOf(box);
    if(e.shiftKey&&state.lastSelectedIndex>=0&&idx>=0){
      const [lo,hi]=idx>=state.lastSelectedIndex?[state.lastSelectedIndex,idx]:[idx,state.lastSelectedIndex];
      const targetChecked=!box.checked;
      for(let i=lo;i<=hi;i++){
        allBoxes[i].checked=targetChecked;
        allBoxes[i].dispatchEvent(new Event('change',{bubbles:true}));
      }
    }else{
      box.checked=!box.checked;
      box.dispatchEvent(new Event('change',{bubbles:true}));
    }
    state.lastSelectedIndex=idx;
  });
  document.addEventListener('click',e=>{const open=e.target.closest('[data-action="open-selected-reels"]');if(!open)return;const selectedVideos=state.selectedFiles.filter(file=>isVideo(file)||file.is_video);if(!selectedVideos.length){showToast('Select at least one video to open Reels');return}state.reelAutoScroll=true;state.customReels=selectedVideos.map((file,index)=>({custom_selection:true,share_id:null,reel_id:`selected-${index}`,relative_path:file.path,path:file.path,source_id:file.source_type==='shared'?file.source_key:'',source_type:file.source_type||'phone',shared:file.source_type==='shared',is_video:true,caption:itemName(file),shared_by:file.source_type==='shared'?(state.shared.find(s=>s.id===file.source_key)?.label||'Shared folder'):'Phone backup'}));state.reelShelf='feed';setPage('reels')});
  document.addEventListener('change',async e=>{const box=e.target.closest('[data-select-path]');if(!box)return;const path=box.dataset.selectPath,sourceType=box.dataset.sourceType||'phone',sourceKey=box.dataset.sourceKey||state.device;state.selectedFiles=state.selectedFiles.filter(x=>!(x.path===path&&x.source_type===sourceType&&x.source_key===sourceKey));if(box.checked)state.selectedFiles.push({path,source_type:sourceType,source_key:sourceKey,size:Number(box.dataset.size||0),modified_time:Number(box.dataset.modified||0),is_video:/\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(path)});syncFolderSelectionCheckboxes();refreshSelectionActions()});
  document.addEventListener('click',async e=>{const seen=e.target.closest('[data-action="mark-seen"]');if(seen){try{await api('/api/notifications/seen',{method:'POST',body:{device_id:state.device,group_ids:state.notificationGroups||[]}});showToast('Notifications marked seen');await notificationsPage()}catch(err){fail(err)}return}const rewind=e.target.closest('[data-action="generate-rewind"]');if(rewind){try{const year=Number(state.rewindYear||new Date().getFullYear());const params={year,...(state.rewindMonth?{month:Number(state.rewindMonth)}:{})};const r=await api(`/api/memories/rewind/generate?${dqs(params)}`,{method:'POST'});if(r.status==='none'){showToast('No indexed media found for that timeframe')}else{showToast(r.message||'Rewind rendering started');await loadRewindStatus()}}catch(err){fail(err)}}});
  const toggleTheme=()=>{const current=localStorage.getItem('pb_theme')||'dark',theme=current==='dark'?'light':current==='light'?'system':'dark';localStorage.setItem('pb_theme',theme);applyTheme(theme)};$('#theme-toggle')?.addEventListener('click',toggleTheme);$('#login-theme-toggle')?.addEventListener('click',toggleTheme);$('#signout').addEventListener('click',async()=>{const linkedDevice=state.webAccountDevice;if(linkedDevice){try{await api(`/api/web-login/logout?${qs({device_id:linkedDevice})}`,{method:'POST'})}catch{}localStorage.removeItem('pb_web_session_token');localStorage.removeItem('pb_web_session_device_id');localStorage.setItem('pb_web_signed_out','1')}else{localStorage.removeItem('pb_api_key');localStorage.removeItem('pb_web_session_token');localStorage.removeItem('pb_web_session_device_id');localStorage.removeItem('pb_web_signed_out');localStorage.removeItem('pb_selected_device')}state.key='';state.webAccountDevice='';state.device='';$('#shell').classList.remove('qr-linked-account');$('#shell').classList.add('hidden');$('#login').classList.remove('hidden');setLoginMode('choice')});const closeAppSidebar=()=>{const sidebar=$('.sidebar'),button=$('#mobile-nav-toggle');sidebar?.classList.remove('open');button?.setAttribute('aria-expanded','false');button?.setAttribute('aria-label','Open navigation')};$('#mobile-nav-toggle')?.addEventListener('click',()=>{const sidebar=$('.sidebar'),button=$('#mobile-nav-toggle'),open=sidebar?.classList.toggle('open')||false;button?.setAttribute('aria-expanded',String(open));button?.setAttribute('aria-label',open?'Close navigation':'Open navigation')});$('#nav-backdrop')?.addEventListener('click',closeAppSidebar);$('#nav')?.addEventListener('click',e=>{if(e.target.closest('a[data-page]'))closeAppSidebar()});document.addEventListener('keydown',e=>{if(e.key==='Escape')closeAppSidebar()});
  document.addEventListener('fullscreenchange',()=>{const viewer=$('#viewer'),button=$('[data-viewer-fullscreen]'),active=document.fullscreenElement===viewer||viewer.classList.contains('photo-fullscreen');if(button){button.textContent=active?'⤢':'⛶';button.setAttribute('aria-label',active?'Exit photo fullscreen':'View photo fullscreen');button.title=active?'Exit fullscreen':'Fullscreen'}});
  $('#viewer').addEventListener('cancel',e=>{if($('.video-speed-picker.is-open')){e.preventDefault();closeVideoSpeedMenus();return}if($('#viewer').classList.contains('photo-fullscreen')){e.preventDefault();$('#viewer').classList.remove('photo-fullscreen')}});
  $('#viewer').addEventListener('click',e=>{
    if(e.target===$('#viewer')){
      const rect=$('#viewer').getBoundingClientRect();
      const inBox=rect.top<=e.clientY&&e.clientY<=rect.bottom&&rect.left<=e.clientX&&e.clientX<=rect.right;
      if(!inBox)$('#viewer').close();
    }
  });
  $('#viewer').addEventListener('close',()=>{
    closeVideoSpeedMenus();
    pauseAllVideos();
    $('#viewer').classList.remove('photo-fullscreen');
    $('#viewer-metadata')?.classList.add('hidden');
    $('[data-viewer-info]')?.classList.remove('active');
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden){endReel2xHold(false);pauseAllVideos()}});
  $('#mobile-bottom-menu')?.addEventListener('click',()=>{
    const sidebar=$('.sidebar'),button=$('#mobile-nav-toggle'),open=sidebar?.classList.toggle('open')||false;
    button?.setAttribute('aria-expanded',String(open));
  });
  function openCommandPalette(){
    const dialog=$('#command-palette'), input=$('#command-palette-input');
    if(!dialog||!input)return;
    input.value='';
    renderCommandPalette('');
    if(!dialog.open)dialog.showModal();
    input.focus();
  }
  function renderCommandPalette(q=''){
    const list=$('#command-palette-list');
    if(!list)return;
    const query=q.trim().toLowerCase();
    const commands=[
      ...Object.entries(titles)
        .filter(([id])=>!(state.webAccountDevice&&(id==='backup'||id==='freeup')))
        .map(([id,label])=>({label:`Go to ${label}`,hint:'Page',run:()=>setPage(id)})),
      {label:'Create new post',hint:'Action',run:()=>openDirectPostModal().catch(fail)},
      {label:'Rewind Studio',hint:'Memories',run:()=>{state.memoryMode='rewind';setPage('memories')}},
      {label:'Toggle light / dark theme',hint:'Theme',run:()=>$('#theme-toggle')?.click()},
      ...(!state.webAccountDevice?state.devices.map(d=>({label:`Switch to ${d.display_name||d.device_name||d.device_id}`,hint:'Device',run:()=>{state.device=d.device_id;localStorage.setItem('pb_selected_device',state.device);state.prefix='';state.selectedFiles=[];state.selectedFolders.clear();state.excludedFolders.clear();state.lastSelectedIndex=-1;state.libraryBrowseCache.clear();state.libraryExpanded.clear();$('#device-select').value=state.device;syncDeviceTitle();renderPage().catch(fail)}})):[])
    ];
    const matched=query?commands.filter(c=>c.label.toLowerCase().includes(query)||c.hint.toLowerCase().includes(query)):commands;
    window._cmdItems=matched;
    list.innerHTML=matched.length?matched.slice(0,12).map((c,i)=>`<button type="button" class="cmd-item ${i===0?'is-selected':''}" data-cmd-idx="${i}"><span>${esc(c.label)}</span><small>${esc(c.hint)}</small></button>`).join(''):'<div class="empty" style="padding:20px">No matching commands</div>';
  }
  document.addEventListener('click',e=>{
    if(e.target.closest('[data-open-command-palette]')){openCommandPalette();return}
    const item=e.target.closest('[data-cmd-idx]');
    if(item){
      const cmd=window._cmdItems?.[Number(item.dataset.cmdIdx)];
      $('#command-palette')?.close();
      cmd?.run();
    }
  });
  $('#command-palette-input')?.addEventListener('input',e=>renderCommandPalette(e.target.value));
  $('#command-palette-input')?.addEventListener('keydown',e=>{
    if(e.key==='Enter'){
      e.preventDefault();
      const cmd=window._cmdItems?.[0];
      $('#command-palette')?.close();
      cmd?.run();
    }
  });
  $('#command-palette')?.addEventListener('click',e=>{if(e.target===$('#command-palette'))$('#command-palette').close()});
  document.addEventListener('dblclick',e=>{
    const card=e.target.closest('.reel-card');
    if(!card||e.target.closest('.reel-controls,.reel-play-toggle,.reel-speed-menu')||isReelClickSuppressed(card))return;
    const unit=card.closest('.reel-unit'), likeBtn=unit?.querySelector('[data-reel-action="like"]');
    if(likeBtn&&!likeBtn.classList.contains('active'))likeBtn.click();
    const burst=document.createElement('span');
    burst.className='reel-heart-burst';
    burst.textContent='❤️';
    card.appendChild(burst);
    setTimeout(()=>burst.remove(),720);
  });
  $('#viewer-body')?.addEventListener('wheel',e=>{
    const img=$('#viewer-body img');
    if(!img||!$('#viewer')?.open)return;
    e.preventDefault();
    applyViewerZoom(state.viewerZoom+(e.deltaY<0?0.25:-0.25));
  },{passive:false});
  document.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();openCommandPalette();return}
    if(['INPUT','TEXTAREA','SELECT'].includes(e.target?.tagName)||e.target?.isContentEditable)return;
    if(e.key==='Escape'&&($('.reel-card.speed-menu-open')||$('.video-speed-picker.is-open'))){e.preventDefault();closeReelSpeedMenu();closeVideoSpeedMenus();return}
    if(state.page==='reels'&&!$('#viewer')?.open&&!$('#reel-library-viewer')?.open&&!$('#reel-comments-dialog')?.open&&!$('#repost-dialog')?.open){
      const feed=$('#reels-feed'), activeCard=state.activeVideo?.closest('.reel-card')||feed?.querySelector('.reel-card');
      if(e.key==='ArrowDown'||e.key==='j'||e.key==='J'){const next=activeCard?.closest('.reel-unit')?.nextElementSibling;if(next?.querySelector('[data-reel-card]')){e.preventDefault();scrollReelUnitIntoView(next);return}}
      if(e.key==='ArrowUp'||e.key==='k'||e.key==='K'){const prev=activeCard?.closest('.reel-unit')?.previousElementSibling;if(prev?.querySelector('[data-reel-card]')){e.preventDefault();scrollReelUnitIntoView(prev);return}}
      if(e.key===' '&&activeCard){e.preventDefault();activeCard.querySelector('[data-reel-control="toggle"]')?.click();return}
      if((e.key==='m'||e.key==='M')&&activeCard){e.preventDefault();activeCard.querySelector('[data-reel-control="mute"]')?.click();return}
      if((e.key==='l'||e.key==='L')&&activeCard){e.preventDefault();activeCard.closest('.reel-unit')?.querySelector('[data-reel-action="like"]')?.click();return}
      if((e.key==='f'||e.key==='F')&&activeCard){e.preventDefault();activeCard.querySelector('[data-reel-control="fullscreen"]')?.click();return}
      if((e.key==='>'||e.key==='<')&&activeCard){
        e.preventDefault();
        const idx=REEL_SPEED_OPTIONS.indexOf(state.reelPlaybackRate);
        const base=idx===-1?REEL_SPEED_OPTIONS.indexOf(1):idx;
        const nextIdx=Math.max(0,Math.min(REEL_SPEED_OPTIONS.length-1,base+(e.key==='>'?1:-1)));
        const nextRate=REEL_SPEED_OPTIONS[nextIdx];
        setReelPlaybackRate(nextRate);
        showToast(`Playback speed ${formatReelSpeed(nextRate)}`);
        return;
      }
    }
    const storyDialog=$('#story-viewer');
    if(storyDialog?.open){
      if(e.key==='ArrowLeft'||e.key==='j'||e.key==='J'){e.preventDefault();advanceStory(-1);return}
      if(e.key==='ArrowRight'||e.key==='k'||e.key==='K'){e.preventDefault();advanceStory(1);return}
      if((e.key==='>'||e.key==='<')&&$('#story-media-container video')){
        e.preventDefault();
        const idx=REEL_SPEED_OPTIONS.indexOf(state.videoPlaybackRate),base=idx===-1?REEL_SPEED_OPTIONS.indexOf(1):idx,nextRate=REEL_SPEED_OPTIONS[Math.max(0,Math.min(REEL_SPEED_OPTIONS.length-1,base+(e.key==='>'?1:-1)))];
        setVideoPlaybackRate(nextRate);showToast(`Playback speed ${formatReelSpeed(nextRate)}`);return;
      }
      if(e.key==='Escape'){storyDialog.close();return}
      if(e.key===' '){
        e.preventDefault();state.storyPaused=!state.storyPaused;
        $('#story-paused-pill')?.classList.toggle('hidden',!state.storyPaused);
        const v=$('#story-media-container video');
        if(v){if(state.storyPaused)v.pause();else v.play().catch(()=>{});}
        return;
      }
    }
    const viewer=$('#viewer');
    if(viewer?.open){
      if(e.key==='i'||e.key==='I'){e.preventDefault();toggleViewerMetadata();return}
      if(e.key==='d'||e.key==='D'){
        e.preventDefault();
        const dlLink=$('#viewer-caption a[download]');
        if(dlLink)dlLink.click();
        return;
      }
      if(e.key==='f'||e.key==='F'){
        e.preventDefault();
        $('[data-viewer-fullscreen]')?.click();
        return;
      }
      if((e.key==='>'||e.key==='<')&&$('#viewer-body video')){
        e.preventDefault();
        const idx=REEL_SPEED_OPTIONS.indexOf(state.videoPlaybackRate),base=idx===-1?REEL_SPEED_OPTIONS.indexOf(1):idx,nextRate=REEL_SPEED_OPTIONS[Math.max(0,Math.min(REEL_SPEED_OPTIONS.length-1,base+(e.key==='>'?1:-1)))];
        setVideoPlaybackRate(nextRate);showToast(`Playback speed ${formatReelSpeed(nextRate)}`);return;
      }
      if(e.key===' '){
        const vid=$('#viewer-body video');
        if(vid){e.preventDefault();if(vid.paused)vid.play().catch(()=>{});else vid.pause();return}
      }
    }
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','j','J','k','K'].includes(e.key))return;
    const reelViewer=$('#reel-library-viewer');
    if(reelViewer?.open){e.preventDefault();moveReelLibrary((e.key==='ArrowDown'||e.key==='ArrowRight'||e.key==='k'||e.key==='K')?1:-1);return}
    if(!viewer?.open||state.viewerItems.length<2)return;
    e.preventDefault();
    const step=(e.key==='ArrowRight'||e.key==='k'||e.key==='K')?1:-1,index=(state.viewerIndex+step+state.viewerItems.length)%state.viewerItems.length;
    openItem(state.viewerItems[index],state.viewerItems,index).catch(fail)
  });
  window.addEventListener('hashchange',()=>{const page=location.hash.slice(1);if(titles[page])setPage(page)});
  
  $('#story-viewer')?.addEventListener('cancel',e=>{if($('.video-speed-picker.is-open')){e.preventDefault();closeVideoSpeedMenus()}});
  $('#story-viewer')?.addEventListener('mousedown',e=>{if(e.target.closest('.story-header,.video-speed-picker'))return;state.storyPaused=true;$('#story-media-container video')?.pause();});
  $('#story-viewer')?.addEventListener('mouseup',e=>{if(e.target.closest('.story-header,.video-speed-picker'))return;state.storyPaused=false;$('#story-media-container video')?.play().catch(()=>{});});
  $('#story-viewer')?.addEventListener('touchstart',e=>{if(e.target.closest('.story-header,.video-speed-picker'))return;state.storyPaused=true;$('#story-media-container video')?.pause();},{passive:true});
  $('#story-viewer')?.addEventListener('touchend',e=>{if(e.target.closest('.story-header,.video-speed-picker'))return;state.storyPaused=false;$('#story-media-container video')?.play().catch(()=>{});});
  $('#story-viewer')?.addEventListener('close',()=>{
    closeVideoSpeedMenus();
    if(state.storyTimer)clearTimeout(state.storyTimer);
    if(state.storyProgressRaf)cancelAnimationFrame(state.storyProgressRaf);
    state.storyProgressRaf=null;
    state.storyTimer=null;
    const v=$('#story-media-container video');
    if(v)v.pause();
    const c=$('#story-media-container');
    if(c)c.innerHTML='';
  });

  init();
})();
