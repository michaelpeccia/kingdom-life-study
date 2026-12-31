/* Kingdom Life Study — reader, marks, packs and concordance.
   Vanilla JS on purpose: no build step, no dependencies, works inside a
   Capacitor WebView and in any browser. */
(() => {
'use strict';

/* ── tiny helpers ─────────────────────────────────────────────────────── */
const $  = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => [...r.querySelectorAll(s)];
const el = (tag, cls, txt) => { const n=document.createElement(tag);
  if(cls) n.className=cls; if(txt!=null) n.textContent=txt; return n; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const debounce = (fn, ms) => { let t; return (...a)=>{clearTimeout(t); t=setTimeout(()=>fn(...a),ms);}; };

/* Open a link without leaving the app.

   Inside Capacitor this hands the URL to Chrome Custom Tabs on Android and
   SFSafariViewController on iOS - a real browser sheet that slides over the app
   with a Done button, so the reader comes straight back to where they were.

   An <iframe> would keep the page literally inside our own layout, but it does
   not work here: BibleGateway and most publishers send X-Frame-Options or a
   frame-ancestors policy that forbids being embedded, so the frame would come
   back blank. The browser sheet is also what both stores expect. */
/* ── Featured product of the week (Kingdom Life Gear) ──────────────────────
   Reads featured/featured.json from the website. Each item has a "from" date;
   the newest item whose date has arrived is shown, so several weeks can be
   queued ahead of time. "show": false hides the banner. Offline, it stays hidden. */
async function loadFeatured(){
  const box = $('#featured-product'); if (!box) return;
  let data;
  try {
    const r = await fetch('featured/featured.json?v=' + Date.now(), {cache: 'no-store'});
    if (!r.ok) return; data = await r.json();
  } catch(e){ return; }
  if (!data || data.show === false) return;
  const today = new Date().toISOString().slice(0, 10);
  const items = (data.items || []).filter(i => i.title && i.url && (!i.from || i.from <= today))
                                  .sort((a, b) => (a.from || '').localeCompare(b.from || ''));
  const it = items[items.length - 1]; if (!it) return;
  if (data.label) $('.featured-kicker', box).textContent = data.label;
  $('.featured-text b', box).textContent = it.title;
  $('.featured-text i', box).textContent = [it.price, it.blurb].filter(Boolean).join(' · ');
  const img = $('.featured-img', box);
  if (it.image){ img.src = 'featured/' + it.image; img.alt = it.title; } else img.remove();
  box.href = it.url;
  box.onclick = e => { e.preventDefault(); openLink(it.url); };
  box.hidden = false;
}

async function openLink(url){
  const P = window.Capacitor && window.Capacitor.Plugins;
  if (P && P.Browser){
    try {
      await P.Browser.open({
        url,
        toolbarColor: State.prefs.theme==='dark' ? '#15161C' : '#1E2B5C',
        presentationStyle: 'popover',
      });
      return;
    } catch(e){ /* fall through to a normal tab */ }
  }
  openOut(url);
}

/* Open a URL from a browser, by clicking a real link.

   window.open() is what this used to do, and on a phone it silently does
   nothing. Once the app has been added to the home screen it runs standalone,
   with no browser chrome and no tab to open into, and both iOS and Android
   refuse the call outright — no error, no window, and a button that looks
   broken. A genuine anchor is navigation rather than script, so the browser
   handles it itself and it works in a tab, in the installed app, and inside a
   WebView. */
function openOut(url){
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  setTimeout(() => a.remove(), 0);
}

/** An anchor that opens in the in-app browser rather than navigating away.

   Only inside Capacitor is the click intercepted. In a browser the anchor is
   left to be an anchor: taking the tap away from the browser and handing the
   URL back to it through script is exactly what stops working once the app is
   installed to a home screen. */
function link(text, url, cls){
  const a = el('a', cls, text);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  const P = window.Capacitor && window.Capacitor.Plugins;
  if (P && P.Browser)
    a.onclick = e => { e.preventDefault(); e.stopPropagation(); openLink(url); };
  return a;
}

function toast(msg){
  const t=$('#toast'); t.textContent=msg; t.hidden=false;
  clearTimeout(toast._t); toast._t=setTimeout(()=>t.hidden=true, 1900);
}

/* ── persistent state ─────────────────────────────────────────────────── */
const LS = {
  get(k, d){ try{ const v=localStorage.getItem('kls.'+k); return v==null?d:JSON.parse(v);}catch(e){return d;} },
  set(k, v){ try{ localStorage.setItem('kls.'+k, JSON.stringify(v)); }catch(e){} }
};

const HL = [
  {id:1, name:'Sun',    css:'var(--h1)'},
  {id:2, name:'Olive',  css:'var(--h2)'},
  {id:3, name:'Sky',    css:'var(--h3)'},
  {id:4, name:'Rose',   css:'var(--h4)'},
  {id:5, name:'Iris',   css:'var(--h5)'},
];

const State = {
  packs: {},                       // id -> pack (loaded lazily)
  manifest: {packs:[]},            // the books shipped inside the app
  catalog: LS.get('catalog', null),// the published library, fetched from the web
  appInfo: null,                   // this build's own name/version, native only
  versions: {},                    // id -> version actually stored on this device
  installed: LS.get('installed', []),
  prefs: LS.get('prefs', {theme:'light', size:19, lh:1.62, showFn:true, dropcap:true}),
  marks: LS.get('marks', {highlights:{}, bookmarks:[]}),
  lex: null,
  topics: [],                      // the teaching handouts, bundled with the app
  topic: null, tblocks: [],        // the study being read, flattened for selection
  mode: 'book',                    // 'book' or 'topic' - which reader owns the verse bar
  book: null, chapter: null, view:'library', selected:[],
  history: [],
};

const saveMarks = () => LS.set('marks', State.marks);
const savePrefs = () => LS.set('prefs', State.prefs);
const vkey = (b,c,v) => `${b}:${c}:${v}`;

/* ── pack storage (IndexedDB; packs are ~1 MB each) ───────────────────── */
const DB = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('kls', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('packs');
    r.onsuccess = () => res(r.result);
    r.onerror   = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('packs', mode), s = t.objectStore('packs');
      const q = fn(s);
      t.oncomplete = () => res(q && q.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    get:  id       => tx('readonly',  s => s.get(id)),
    put:  (id, v)  => tx('readwrite', s => s.put(v, id)),
    del:  id       => tx('readwrite', s => s.delete(id)),
    keys: ()       => tx('readonly',  s => s.getAllKeys()),
  };
})();

async function loadPack(id){
  if (State.packs[id]) return State.packs[id];
  const p = await DB.get(id);
  if (p) State.packs[id] = p;
  return p;
}

/* ── the published library ────────────────────────────────────────────────
   Books finished after this build shipped are listed in a catalogue file on the
   web. The app only ever hard-codes the address of that one file (it comes down
   in packs/manifest.json, written by export_pack.py); every book URL is read out
   of the catalogue itself. So a book moving host is an edit to the catalogue,
   not a new release of the app.

   The catalogue is optional in every sense: it is fetched without blocking boot,
   the last good copy is kept in localStorage so the Library still shows what is
   available on a plane, and a book already on the device never depends on it. */
const CATALOG_TIMEOUT = 8000;

async function fetchCatalog(){
  const base = State.manifest && State.manifest.catalog;
  if (!base) return null;
  // GitHub's raw CDN caches for a few minutes; the timestamp defeats that so
  // "Check for new books" means what it says.
  const url = base + (base.includes('?') ? '&' : '?') + 'ts=' + Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), CATALOG_TIMEOUT);
  try {
    const r = await fetch(url, {cache:'no-store', signal: ctl.signal});
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const cat = await r.json();
    if (!cat || !Array.isArray(cat.packs)) throw new Error('not a catalogue');
    cat.fetchedAt = Date.now();
    State.catalog = cat;
    LS.set('catalog', cat);
    return cat;
  } catch(e){
    console.warn('catalogue unavailable', e);
    return null;
  } finally { clearTimeout(timer); }
}

/* The bundled manifest and the catalogue, reconciled into one list for the
   Library. A catalogue entry only displaces the shipped one when it is actually
   newer, so a stale or malformed catalogue can never downgrade a bundled book —
   and `file` and `bundled` always survive, because they are what the offline
   fallback installs from. */
function libraryEntries(){
  const out = new Map();
  for (const p of State.manifest.packs) out.set(p.id, Object.assign({}, p));

  const app = State.manifest.packFormat || 1;
  for (const p of (State.catalog && State.catalog.packs) || []){
    if (!p || !p.id || !p.url) continue;
    if ((p.packFormat || 1) > app) continue;      // needs a newer app than this
    const cur = out.get(p.id);
    if (!cur){ out.set(p.id, Object.assign({}, p, {remote:true})); continue; }
    if ((p.version || 0) > (cur.version || 0))
      out.set(p.id, Object.assign({}, cur, p,
                                  {bundled: cur.bundled, file: cur.file, remote:true}));
  }
  return [...out.values()];
}

/** What each installed book is actually at, read from storage rather than
    assumed — the Update badge is only honest if it compares against this. */
async function readInstalledVersions(){
  const out = {};
  for (const id of State.installed){
    try {
      const p = State.packs[id] || await DB.get(id);
      if (p) out[id] = p.version || 1;
    } catch(e){ /* unreadable; treated as unknown, never as up to date */ }
  }
  return out;
}

/* ── app updates ──────────────────────────────────────────────────────────
   The catalogue carries the published APK alongside the books, so the app can
   notice when a newer build exists. It cannot install it: Android will not let
   a sideloaded app replace itself silently, and asking for that permission is
   not worth it here. So this offers the download and the reader taps the file
   to install, exactly as they did the first time. */
async function readAppInfo(){
  const P = window.Capacitor && window.Capacitor.Plugins;
  if (!(P && P.App && P.App.getInfo)) return null;   // a browser has no build number
  try { return await P.App.getInfo(); } catch(e){ return null; }
}

function renderAppUpdate(){
  const box = $('#app-update');
  if (!box) return;
  box.hidden = true; box.innerHTML = '';

  const pub = State.catalog && State.catalog.app;
  const info = State.appInfo;
  if (!pub || !pub.url || !info) return;

  const have = parseInt(info.build, 10);
  if (!isFinite(have) || !(pub.versionCode > have)) return;

  box.append(el('h4', null, 'App update available'));
  box.append(el('p', null,
    `Version ${pub.version} — you have ${info.version}. ` +
    `${(pub.bytes/1048576).toFixed(1)} MB download.`));
  const b = el('button', 'go solid', 'Download');
  b.onclick = () => {
    openLink(pub.url);
    toast('Open the downloaded file to install');
  };
  box.append(b);
  box.hidden = false;
}

const isUpdatable = p => !!(
  State.installed.includes(p.id) &&
  // an unknown stored version means unreadable, not up to date — say nothing
  // rather than promise an update that might do no such thing
  State.versions[p.id] != null &&
  (p.version || 1) > State.versions[p.id] &&
  (p.url || p.bundled));

async function refreshCatalog(opts={}){
  const btn = $('#btn-refresh');
  if (btn && !opts.quiet){ btn.disabled = true; btn.textContent = 'Checking…'; }
  const cat = await fetchCatalog();
  if (btn){ btn.disabled = false; btn.textContent = 'Check for new books'; }
  renderLibrary();

  if (!opts.quiet){
    if (!cat){ toast('Could not reach the library — check your connection'); return null; }
    const entries = libraryEntries();
    const fresh = entries.filter(p => !State.installed.includes(p.id) && p.remote).length;
    const updates = entries.filter(isUpdatable).length;
    const bits = [];
    if (fresh)   bits.push(`${fresh} new book${fresh>1?'s':''}`);
    if (updates) bits.push(`${updates} update${updates>1?'s':''}`);
    toast(bits.length ? bits.join(' and ') + ' available' : 'Everything is up to date');
  }
  return cat;
}

/* ── boot ─────────────────────────────────────────────────────────────── */
async function boot(){
  const msg = $('#boot-msg'), bar = $('#boot-bar');
  const step = (t, pct) => { msg.textContent = t; bar.style.width = pct+'%'; };

  applyPrefs();
  step('Reading the library index…', 15);
  try {
    State.manifest = await (await fetch('packs/manifest.json', {cache:'no-store'})).json();
  } catch(e){ State.manifest = {packs:[]}; }

  const keys = await DB.keys().catch(()=>[]);
  State.installed = State.installed.filter(id => keys.includes(id));

  // Install the bundled books on first run, and — just as important — replace any
  // already-installed book whose copy inside the app is newer. Without the version
  // check a pack cached in IndexedDB would keep its old content forever: after the
  // dead commentary links were corrected the files were right but the app still
  // served the stale pack it had stored on first launch.
  for (const b of State.manifest.packs){
    const have = State.installed.includes(b.id);
    if (!have && !b.bundled) continue;        // optional books wait to be added
    let stored = 0;
    if (have){
      try {
        const cur = await DB.get(b.id);
        stored = (cur && cur.version) || 0;
      } catch(e){ stored = 0; }
      if (stored >= (b.version || 1)) continue;
    }
    step(`${have ? 'Updating' : 'Installing'} ${b.title}…`, 45);
    try {
      const pack = await (await fetch('packs/'+b.file, {cache:'no-store'})).json();
      await DB.put(b.id, pack);
      if (!have) State.installed.push(b.id);
      if (have) console.info(`updated ${b.id}: v${stored} -> v${pack.version}`);
    } catch(e){ console.warn('pack install failed', b.id, e); }
  }
  LS.set('installed', State.installed);
  State.versions = await readInstalledVersions();
  State.appInfo = await readAppInfo();

  step('Opening…', 90);
  await loadTopics();
  bindUI();
  renderLibrary();

  // Deliberately not awaited. The app must open at the same speed with no
  // network at all, so the catalogue arrives late and re-renders the Library
  // when it does.
  refreshCatalog({quiet:true});

  // A shared link names the study it was shared for, and that wins over
  // wherever this device happened to leave off.
  const wanted = readHash();
  const last = LS.get('last', null);
  if (wanted && State.topics.some(t => t.id === wanted)){
    await openTopic(wanted);
  } else if (last && State.installed.includes(last.book)){
    await openBook(last.book, true);
    if (last.chapter) await openChapter(last.chapter, last.verse);
  } else {
    go('library');
  }

  step('Ready', 100);
  setTimeout(()=>{ $('#boot').remove(); $('#topbar').hidden=false; $('#tabbar').hidden=false; }, 180);
}

/* ── prefs ────────────────────────────────────────────────────────────── */
function applyPrefs(){
  const p = State.prefs;
  document.documentElement.dataset.theme = p.theme;
  document.documentElement.style.setProperty('--reading', p.size+'px');
  document.documentElement.style.setProperty('--lh', p.lh);
  document.documentElement.style.setProperty('--pop', (p.pop || 16)+'px');
  document.body.classList.toggle('no-dropcap', !p.dropcap);
}

/* ── navigation ───────────────────────────────────────────────────────── */
const VIEWS = ['library','books','topics','prayers','testimonies','printables','devotionals','devotional','armor','year','apps','connect','book','front','read','search','marks','lex','topic','guides','guide','bible','bibleread'];
function go(view, opts={}){
  if (State.view !== view && !opts.replace) State.history.push(State.view);
  State.view = view;
  // both readers own the bar; everywhere else it is dismissed
  if (view !== 'read' && view !== 'topic' && view !== 'bibleread') hideVerseBar();
  if (view !== 'topic') clearHash();
  const reading = view === 'read' || view === 'bibleread';
  $('#prev-ch').hidden = !reading;
  $('#next-ch').hidden = !reading;
  VIEWS.forEach(v => $('#view-'+v).classList.toggle('on', v===view));
  $$('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.go===view));
  $('#btn-back').hidden = ['library','search','marks','lex'].includes(view);
  $('#btn-chapters').hidden = !reading;
  window.scrollTo(0, opts.keepScroll ? window.scrollY : 0);
  setTitle(view);
  if (view === 'bible') renderBible();   // fresh "Continue reading" and audio marks
}
function back(){
  const prev = State.history.pop() || 'library';
  State.view = null; go(prev, {replace:true});
}
function setTitle(view){
  const b = State.book, t=$('#top-title'), s=$('#top-sub');
  const map = {library:'Library', books:'Bible Study', topics:'Further Study',
               prayers:'Prayers & Deliverance',
               testimonies:'Testimonies',
               printables:'Free Printables',
               devotional:'Daily Devotional',
               devotionals:'Devotionals',
               armor:'Armor of Elohim',
               year:'Through the Year',
               apps:'More from Kingdom Life',
               connect:'Connect with us', search:'Search', marks:'Marks', lex:'Concordance',
               bible:'Read the Bible'};
  if (view==='bibleread'){ t.textContent=`${Bible.book} ${Bible.chapter}`; s.textContent=Bible.apoc ? APOC_TITLE : Bible.lxx ? LXX.title : SCRIPTURE.title; return; }
  if (map[view]) { t.textContent = map[view]; s.textContent=''; return; }
  if (view==='book'){ t.textContent=b?b.title:''; s.textContent=b?`${b.chapterCount} chapters`:''; return; }
  if (view==='front'){ t.textContent=b?b.title:''; s.textContent='Front matter'; return; }
  if (view==='guides'){ t.textContent=(State.guideBook&&State.guideBook.title)||'Study guides'; s.textContent='Study guides'; return; }
  if (view==='guide'){ const g=State.guide;
    t.textContent = g ? (g.title||'Study guide') : 'Study guide';
    s.textContent = g ? (g.chapters||'') : ''; return; }
  if (view==='topic'){ const s2 = State.topic;
    t.textContent = s2 ? s2.title : 'Topic Study';
    s.textContent = s2 ? (s2.subtitle || 'Topic study') : ''; return; }
  if (view==='read'){ t.textContent = b? `${b.title} ${State.chapter}` : '';
    const ch = currentChapter(); s.textContent = ch? ch.title : ''; }
}

/* ── ministry links, and how Further Study is grouped ─────────────────────
   These live here rather than in topics.json because that file is generated:
   a rebuild replaces it, and anything hand-added to it is lost. A study whose
   id is not listed below still shows up, under "More studies" at the end. */
const MINISTRY = {
  youtube:   'https://www.youtube.com/@MichaelBenYahKingdomLife777',
  // The uploads player needs the channel ID, not the handle. Fill this in with
  // the UC… id and the YouTube panel switches from a link card to a real
  // in-app player. Leave it empty and the card is shown instead.
  channelId: 'UCgDBnLbtkIr_LAyEarUZYXA',
  // Extra playlists on the YouTube tab, after "Latest" (the uploads player).
  // To add one: a label and the id after list= in the playlist link.
  youtubePlaylists: [
    ['Ancient Path Mix', 'PLCLBFwfQjpegji_STE-qUR3qlvUVUg6FZ'],
  ],
  facebookPages: [
    ['Kingdom Life', 'https://www.facebook.com/Kingdomlifeministry777'],
    ['Kingdom Life', 'PASTE_REAL_PAGE_URL_HERE'],
    ['Michael', 'https://www.facebook.com/MichaelBenYah777'],
    ['Rebekah', 'https://www.facebook.com/77rainbows'],
  ],
  email:     'michaelbenyah@kingdom-life-ministry.com',
  support: [
    ['Kingdom Life Gear', 'https://kingdomlifegear.etsy.com'],
    ['Venmo',             'https://venmo.com/u/Michael-Peccia'],
    ['Cash App',          'https://cash.app/$mikepeccia'],
  ],
};

/* ── the scripture text ───────────────────────────────────────────────────
   The handouts cite about fifty different books, so a passage popup inside a
   handout almost never had a book pack to read from and fell through to the
   web. This is the whole World English Bible, public domain, stored beside the
   book packs and read by the popup when no installed book covers the passage.
   It is optional: nothing here changes until the reader installs it. */
const SCRIPTURE = {
  id:      'scripture-web',
  title:   'World English Bible',
  version: 1,
  bytes:   4230133,
  url:     'https://raw.githubusercontent.com/michaelpeccia/kingdom-life-packs/main/scripture-web.json',
};

/* ── the Septuagint ──────────────────────────────────────────────────────
   The LXX2012 Old Testament (public domain), built by build_lxx.py into the
   same layout as the WEB text and stored beside it. The Greek has Kyrios
   (Lord); YHWH is restored where the Hebrew has the name. Psalms keep the
   Greek numbers. LXX2012 has no Nehemiah, so that book reads from the WEB.
   Marks made in the LXX get their own id (bible-lxx-<book>) so a highlight
   on LXX Psalm 22 never lands on WEB Psalm 22. */
const LXX = {
  id:      'scripture-lxx',
  title:   'Septuagint (LXX2012)',
  url:     'https://raw.githubusercontent.com/michaelpeccia/kingdom-life-packs/main/scripture-lxx.json',
  note:    'The Greek text says Kyrios (Lord). Kingdom Life Ministry has restored YHWH where the ' +
           'Hebrew has the name; the Greek itself does not contain it. Joshua is shown where the ' +
           'Greek spells that name Iesous.',
  version: 2,          // raise this with "version" in scripture-lxx.json to refresh copies already on devices
};
let lxxCache = null, lxxRefreshed = false;
async function loadLxx(){
  if (lxxCache) return lxxCache;
  const v = await DB.get(LXX.id);
  if (v && v.books){
    lxxCache = v;
    if ((v.version || 1) < LXX.version) refreshLxx();   // in the background; the stored copy shows meanwhile
  }
  return lxxCache;
}
/* Swap an older stored copy for the corrected one. Marks are kept by verse, so they stay put. */
async function refreshLxx(){
  if (lxxRefreshed || navigator.onLine === false) return;
  lxxRefreshed = true;                                  // one try per visit
  try {
    const r = await fetch(LXX.url, {cache:'no-store'});
    if (!r.ok) return;
    const data = await r.json();
    if (!data || !data.books || !data.books.Genesis || (data.version || 1) <= ((lxxCache && lxxCache.version) || 1)) return;
    await DB.put(LXX.id, data);
    lxxCache = data;
    State.versions[LXX.id] = data.version;
    if (State.view === 'bibleread' && Bible.lxx) openBibleChapter(Bible.book, Bible.chapter, {keepScroll: true});
  } catch(e){}
}
const lxxInstalled = () => State.installed.includes(LXX.id);
let bibleText = LS.get('bibleText', 'web');           // which text the reader shows for the OT
function setBibleText(id){ bibleText = id; LS.set('bibleText', id); }
const lxxHas = book => !!(lxxCache && lxxCache.books[book]);

async function installLxx(btn){
  const label = btn ? btn.textContent : '';
  if (btn){ btn.disabled = true; btn.textContent = 'Downloading…'; }
  try {
    const r = await fetch(LXX.url, {cache:'no-store'});
    if (!r.ok) throw new Error('the download failed (HTTP ' + r.status + ')');
    const data = await r.json();
    if (!data || !data.books || !data.books.Genesis) throw new Error('that file is not the Septuagint text');
    await DB.put(LXX.id, data);
    lxxCache = data;
    if (!State.installed.includes(LXX.id)) State.installed.push(LXX.id);
    LS.set('installed', State.installed);
    State.versions[LXX.id] = data.version || 1;
    toast('Septuagint installed');
    return true;
  } catch(e){
    if (btn){ btn.disabled = false; btn.textContent = label; }
    toast('Install failed — ' + e.message);
    return false;
  }
}

/* Greek Psalm number -> the Hebrew (and English Bible) number */
function hebrewPsalm(n){
  n = +n;
  if (n <= 8 || n >= 148) return String(n);
  if (n === 9)   return '9–10';
  // LXX2012 keeps Hebrew 114, 115 and 116 as three separate psalms
  if (n <= 145)  return String(n + 1);
  return '147';
}

/* Names the handouts use that differ from the book names in the text. */
const BOOK_ALIASES = {
  'psalm': 'Psalms',
  'song of songs': 'Song of Solomon',
  'canticles': 'Song of Solomon',
  'revelations': 'Revelation',
  'ecclesiasties': 'Ecclesiastes',
};

const TOPIC_SECTIONS = [
  ['Grace and the Instructions',   ['we-establish-the-torah']],
  ['Who Yahshua Is',               ['yahshua-is-yhwh', 'aleph-and-tav', 'yahshua-is-the-father', 'when-was-yahshua-born']],
  ['The Covenant and Who You Are', ['the-marriage-covenant', 'who-you-are']],
  ['Marriage and Family',          ['yhwhs-design-for-marriage', 'husbands-love-your-wives', 'wives-submit-to-your-husbands', 'instructions-for-the-man-of-the-house', 'instructions-for-the-woman-of-the-house', 'narcissistic-abuse', 'sex-before-marriage', 'polygamy', 'a-womans-flow']],
  ['The Sabbath',                  ['the-seventh-day', 'sabbath-fire-and-food', 'when-does-the-day-begin']],
  ['Appointed Times',              ['the-sabbath', 'the-seven-feasts', 'passover', 'unleavened-bread', 'firstfruits', 'shavuot', 'yom-teruah', 'the-day-of-atonement', 'the-feast-of-tabernacles']],
  ['Feasts of Remembrance',        ['why-was-yahshua-at-hanukkah']],
  ['Set Apart Living',             ['why-we-dont-eat-pig', 'tithe', 'walk-by-the-spirit', 'always-learning-never-arriving']],
  ['Prophecy and Revelation',             ['we-do-not-go-up', 'heaven-comes-to-earth', 'the-resurrection-our-glorified-bodies', 'two-witnesses-and-the-144000', 'the-second-exodus', 'end-time-deceptions', 'seals-trumpets-and-bowls']],
  ['Unholy Days',             ['halloween', 'christmas', 'new-years-day']],
  ['Spiritual Warfare',            ['armor-of-elohim', 'chaos-monsters-in-scripture', 'the-jezebel-spirit']],
];

/* Prayers live on their own screen off the Library, not inside Further
   Study. Listed here so renderTopics can leave them out and renderPrayers
   can pick them up. Order here is the order they appear. */
const PRAYER_TOPICS = ['prayer-for-the-bloodline', 'curse-line', 'praying-over-your-marriage', 'the-spirit-of-lust',
                       'deliverance-prayer-spirit-of-lust',
                       'marriage-prayer-glenn-atkinson', 'forgiveness'];

/* Testimonies live on their own screen too. A testimony is not a teaching.
   It is somebody telling you what YHWH did, and it should be findable as
   itself rather than sitting in a list of handouts. */
const TESTIMONY_TOPICS = ['testimony', 'rebekah-testimony'];

/* Two studies that name each other as companions on their own title pages. */
const TOPIC_COMPANION = {
  'the-marriage-covenant': 'who-you-are',
  'who-you-are':           'the-marriage-covenant',
};

/* ── library ──────────────────────────────────────────────────────────── */
function renderLibrary(){
  const inst = $('#installed-list'), avail = $('#available-list');
  inst.innerHTML=''; avail.innerHTML='';

  const entries = libraryEntries();
  const byId = Object.fromEntries(entries.map(p=>[p.id,p]));
  const installed = State.installed.map(id => byId[id]).filter(Boolean);
  const others = entries.filter(p => !State.installed.includes(p.id));

  if (!installed.length) inst.append(el('p','empty','No books installed yet.'));
  installed.forEach(p => {
    const stale = isUpdatable(p);
    const c = el('div','card');
    c.append(el('i','spine'));
    const m = el('div','meta');
    m.append(el('h4',null,p.title),
             el('p',null,`${p.chapters} chapters · ${(p.verses||0).toLocaleString()} verses · ${p.footnotes} footnotes · ${p.translation}`));
    if (stale) m.append(el('p','badge','Updated edition available'));
    c.append(m);
    if (stale){
      const u = el('button','go solid','Update');
      u.onclick = () => installPack(p, u, 'update');
      c.append(u);
    }
    const b = el('button', stale ? 'go' : 'go solid', 'Open');
    b.onclick = () => openBook(p.id);
    c.append(b);
    c.oncontextmenu = e => { e.preventDefault(); confirmRemove(p); };
    inst.append(c);
  });

  if (!others.length) avail.append(el('p','empty','Everything available is installed.'));
  others.forEach(p => {
    const c = el('div','card');
    c.append(el('i','spine'));
    const m = el('div','meta');
    const size = p.bytes ? ` · ${(p.bytes/1048576).toFixed(1)} MB download` : '';
    m.append(el('h4',null,p.title), el('p',null,`${p.chapters} chapters${size}`));
    c.append(m);
    const b = el('button','go','Install');
    b.onclick = () => installPack(p, b);
    c.append(b);
    avail.append(c);
  });

  $('#store-hint').textContent = others.length
    ? 'Installed books are stored on this device and read offline.'
    : 'More books will appear here as they are published.';

  renderTopics();
  renderPrayers();
  renderTestimonies();
  renderAppUpdate();
  renderScriptureCard();
  renderHubCounts();

  const when = State.catalog && State.catalog.fetchedAt;
  $('#catalog-hint').textContent = when
    ? 'Library list last checked ' + relativeTime(when) + '.'
    : 'The list of available books is fetched when you are online.';
}

/* The two hub buttons say what is actually behind them, so the front page is
   not two unlabelled doors. */
function renderHubCounts(){
  // count what Further Study actually lists: not the prayers, not the
  // testimonies, and not the devotional days, each of which has its own screen
  const elsewhere = new Set([...PRAYER_TOPICS, ...TESTIMONY_TOPICS,
                             ...DEVOTIONAL.days.map(d => d.id),
                             ...ARMOR.days.map(d => d.id)]);
  const nb = State.installed.length;
  const nt = State.topics.filter(t => !elsewhere.has(t.id)).length;
  const b = $('#hub-books-sub'), t = $('#hub-topics-sub');
  if (b) b.textContent = nb
    ? `${nb} book${nb===1?'':'s'} on this device`
    : 'The book studies, none installed yet';
  if (t) t.textContent = nt
    ? `${nt} teaching handout${nt===1?'':'s'}`
    : 'The teaching handouts';
}

function relativeTime(ts){
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1)    return 'just now';
  if (mins < 60)   return mins + (mins===1 ? ' minute ago' : ' minutes ago');
  const hrs = Math.round(mins/60);
  if (hrs < 24)    return hrs + (hrs===1 ? ' hour ago' : ' hours ago');
  const days = Math.round(hrs/24);
  return days + (days===1 ? ' day ago' : ' days ago');
}

/* Install or replace a book. The file may now come off the internet rather than
   out of the APK, so everything about it is checked before it is allowed to
   overwrite what is already on the device. */
async function installPack(entry, btn, mode){
  const updating = mode === 'update';
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = updating ? 'Updating…' : 'Installing…';
  try {
    const url = entry.url || ('packs/' + entry.file);
    const r = await fetch(url, {cache:'no-store'});
    if (!r.ok) throw new Error('the download failed (HTTP ' + r.status + ')');
    const pack = await r.json();

    if (!pack || !Array.isArray(pack.chapters) || !pack.chapters.length)
      throw new Error('that file is not a book');
    if (pack.id !== entry.id)
      throw new Error('the library list and the file disagree');
    if ((pack.packFormat || 1) > (State.manifest.packFormat || 1))
      throw new Error('this book needs a newer version of the app');

    await DB.put(entry.id, pack);
    if (!State.installed.includes(entry.id)) State.installed.push(entry.id);
    LS.set('installed', State.installed);
    State.packs[entry.id] = pack;
    State.versions[entry.id] = pack.version || 1;
    // Whatever is on screen is now holding the previous copy of this book, so
    // re-point it or the reader keeps showing the old text until a restart.
    if (State.book && State.book.id === entry.id) await openBook(entry.id, true);

    toast(entry.title + (updating ? ' updated' : ' installed'));
    renderLibrary();
  } catch(e){
    btn.disabled = false; btn.textContent = label;
    toast((updating ? 'Update' : 'Install') + ' failed — ' + e.message);
  }
}

function confirmRemove(entry){
  sheet(entry.title, body => {
    body.append(el('p',null,'Remove this book from the device? Your highlights and bookmarks are kept and will return if you reinstall.'));
    const b = el('button','primary','Remove book');
    b.onclick = async () => {
      await DB.del(entry.id);
      State.installed = State.installed.filter(i=>i!==entry.id);
      delete State.packs[entry.id];
      LS.set('installed', State.installed);
      closeSheet(); renderLibrary(); toast('Removed');
    };
    body.append(b);
  });
}

/* ── book contents ────────────────────────────────────────────────────── */
async function openBook(id, quiet){
  const pack = await loadPack(id);
  if (!pack){ toast('That book is not installed'); return; }
  State.book = pack; State.chapter = null;
  $('#book-title').textContent = pack.title;
  $('#book-sub').textContent = pack.subtitle || '';
  $('#book-stats').innerHTML =
    `<div><b>${pack.chapterCount}</b>chapters</div>
     <div><b>${pack.verseCount.toLocaleString()}</b>verses</div>
     <div><b>${pack.footnoteCount}</b>footnotes</div>
     <div><b>${pack.translation}</b>text</div>`;

  const fl = $('#front-list'); fl.innerHTML='';
  (pack.front||[]).forEach((f,i) => {
    const b = el('button',null,f.title); b.onclick = () => openFront(i); fl.append(b);
  });

  const grid = $('#chapter-grid'); grid.innerHTML='';
  pack.chapters.forEach(ch => {
    const b = el('button',null,String(ch.num));
    if (readMarker(pack.id, ch.num)) b.classList.add('read');
    b.onclick = () => openChapter(ch.num);
    grid.append(b);
  });

  fillGuideEntry(pack);

  if (!quiet) go('book');
}

function readMarker(book, ch){
  const seen = LS.get('seen', {});
  return seen[book+':'+ch];
}
function markSeen(book, ch){
  const seen = LS.get('seen', {}); seen[book+':'+ch]=1; LS.set('seen', seen);
}

function openFront(i){
  const f = State.book.front[i];
  const box = $('#front-body'); box.innerHTML='';
  box.append(el('p','kicker', State.book.title));
  box.append(el('h2','chapter', f.title));
  f.sections.forEach(sec => {
    if (sec.heading){
      const h = el('h3'); h.style.cursor='default';
      h.append(el('span',null,sec.heading)); box.append(h);
    }
    sec.items.forEach(it => {
      if (it.type==='list'){
        const ul=el('ul');
        it.values.forEach(v => { const li=el('li'); li.innerHTML=inlineBold(v); ul.append(li); });
        box.append(ul);
      } else {
        const p=el('p'); p.innerHTML=inlineBold(it.value); box.append(p);
      }
    });
  });
  go('front');
}
const inlineBold = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

/* ── reader ───────────────────────────────────────────────────────────── */
const currentChapter = () => State.book && State.book.chapters.find(c=>c.num===State.chapter);

/* The second reference table is named per book — "Messianic Connections" in
   Jeremiah, "Prophecy Fulfilled" in Matthew. Packs built before this key existed
   fall back to the Jeremiah wording. */
const label2 = () => (State.book && State.book.labels && State.book.labels.table2)
  || 'Messianic Connections';
const label2Note = () => (State.book && State.book.labels && State.book.labels.table2Note)
  || 'Messianic Connection';

async function openChapter(num, scrollToVerse){
  const pack = State.book; if(!pack) return;
  const ch = pack.chapters.find(c=>c.num===num); if(!ch) return;
  State.chapter = num; State.mode = 'book'; hideVerseBar();
  markSeen(pack.id, num);
  LS.set('last', {book:pack.id, chapter:num, verse:scrollToVerse||null});

  const box = $('#read-body'); box.innerHTML='';
  box.append(el('p','kicker', `${pack.title} ${num}`));
  box.append(el('h2','chapter', ch.title));

  box.append(sectionBlock('Introduction', open=true, panel => {
    panel.classList.add('intro');
    ch.intro.forEach(p => panel.append(el('p',null,p)));
  }));

  const scripture = sectionBlock(`${pack.title} ${num}:1–${ch.verseCount}`, true, panel => {
    for (let v=1; v<=ch.verseCount; v++){
      const text = ch.verses[String(v)]; if (text==null) continue;
      panel.append(renderVerse(pack, ch, v, text));
    }
  });
  box.append(scripture);

  box.append(sectionBlock('Key Notes', false, panel => {
    const ul=el('ul'); ch.keyNotes.forEach(n => ul.append(el('li',null,n))); panel.append(ul);
  }));
  box.append(sectionBlock('Key Cross-References', false, panel => {
    panel.append(refTable('Topic', ch.xrefs));
  }));
  box.append(sectionBlock(label2(), false, panel => {
    panel.append(refTable(State.book.labels && State.book.labels.table2Head || 'Connection',
                          ch.messianic));
  }));
  box.append(sectionBlock('For Further Study', false, panel => {
    const ul=el('ul');
    ch.further.forEach(f => {
      const li=el('li');
      li.append(link(f.name, f.url), document.createTextNode(' — '+f.desc)); ul.append(li);
    });
    panel.append(ul);
  }));

  const part = (pack.parts||[]).find(p => p.afterChapter===num);
  if (part) box.append(sectionBlock(part.title, false, panel => {
    const ul=el('ul'); part.items.forEach(t => ul.append(el('li',null,t))); panel.append(ul);
  }));

  const i = pack.chapters.findIndex(c=>c.num===num);
  const prev = i>0 ? pack.chapters[i-1] : null;
  const next = i<pack.chapters.length-1 ? pack.chapters[i+1] : null;
  $('#prev-ch').disabled = !prev;
  $('#next-ch').disabled = !next;
  $('#prev-num').textContent = prev ? prev.num : '';
  $('#next-num').textContent = next ? next.num : '';

  go('read');
  if (scrollToVerse){
    const n = box.querySelector(`.verse[data-v="${scrollToVerse}"]`);
    if (n) setTimeout(()=>n.scrollIntoView({block:'center'}), 60);
  }
}

function sectionBlock(title, open, fill){
  const s = el('section'); if(!open) s.classList.add('closed');
  const h = el('h3');
  h.append(el('span',null,title), el('span','tw','▾'));
  h.onclick = () => s.classList.toggle('closed');
  const panel = el('div','panel');
  fill(panel);
  s.append(h, panel);
  return s;
}

function refTable(head, rows){
  const t = el('table','tbl');
  const hr = el('tr'); hr.append(el('th',null,head), el('th',null,'References')); t.append(hr);
  rows.forEach(r => {
    const tr=el('tr'); tr.append(el('td',null,r.topic));
    const td=el('td');
    r.refs.forEach(ref => {
      const a=el('a','reflink',ref);
      a.href='#'; a.onclick = e => { e.preventDefault(); showRef(ref); };
      td.append(a);
    });
    tr.append(td); t.append(tr);
  });
  return t;
}

function renderVerse(pack, ch, v, text){
  const d = el('div','verse');
  d.dataset.v = v;
  const hl = State.marks.highlights[vkey(pack.id, ch.num, v)];
  if (hl) d.dataset.hl = hl;
  d.append(el('span','vn', String(v)));
  d.append(document.createTextNode(text));

  const notes = ch.footnotes[String(v)];
  if (notes && State.prefs.showFn){
    notes.forEach((n, i) => {
      if (i) d.append(el('span','fnm', ','));
      const m = el('span','fnm', String(n.n));
      m.onclick = e => { e.stopPropagation(); showFootnote(n); };
      d.append(m);
    });
  }
  if (State.marks.bookmarks.some(b => b.book===pack.id && b.chapter===ch.num && b.verse===v))
    d.append(el('span','bm','❏'));

  d.onclick = () => selectVerse(v, d);
  return d;
}

/* Which reader the verse bar is working for. The study books and the Bible
   reader share one bar and one store of marks; a Bible mark is filed under
   "bible-<book>" (bible-genesis, bible-1-john) so it never collides with a
   study book of the same name. */
const inBible  = () => State.mode === 'bible';
const curId    = () => inBible() ? (Bible.apoc ? apocBibleId(Bible.book) : Bible.lxx ? lxxBibleId(Bible.book) : bibleId(Bible.book)) : State.book.id;
const curTitle = () => inBible() ? Bible.book : State.book.title;
const curCh    = () => inBible() ? Bible.chapter : State.chapter;
function reopenAt(v){
  if (inBible()) openBibleChapter(Bible.book, Bible.chapter, {verse:v, keepScroll:true});
  else openChapter(State.chapter, v);
}

/* ── verse selection + marks ──────────────────────────────────────────────
   State.selected is a sorted array of verse numbers. Tapping toggles a verse in
   or out, so a passage can be highlighted or copied in one go, and the verses
   need not be next to each other. */
function selectVerse(v, node){
  const i = State.selected.indexOf(v);
  if (i >= 0){ State.selected.splice(i, 1); node.classList.remove('sel'); }
  else { State.selected.push(v); State.selected.sort((a,b)=>a-b); node.classList.add('sel'); }
  if (!State.selected.length){ hideVerseBar(); return; }
  showVerseBar();
}

function hideVerseBar(){
  State.selected = [];
  $('#verse-bar').hidden = true;
  $$('.verse.sel, .unit.sel').forEach(n=>n.classList.remove('sel'));
}

/** "3:1", "3:1-4", "3:1-3,7" - runs collapsed, gaps kept. */
function selectionRef(){
  const vs = State.selected;
  if (!vs.length) return '';
  const parts = [];
  let start = vs[0], prev = vs[0];
  for (let i = 1; i <= vs.length; i++){
    if (vs[i] === prev + 1){ prev = vs[i]; continue; }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = prev = vs[i];
  }
  return `${curTitle()} ${curCh()}:${parts.join(',')}`;
}

function showVerseBar(){
  const bar = $('#verse-bar');
  const vs = State.selected;
  const topic = State.mode === 'topic';
  const keyOf = i => topic ? topicKey(i) : vkey(curId(), curCh(), i);

  $('#vb-ref').textContent = (topic ? topicSelectionLabel() : selectionRef())
    + (vs.length > 1 ? `  (${vs.length} ${topic ? 'paragraphs' : 'verses'})` : '');

  // A swatch reads as "on" only when every selected verse already carries it,
  // so a mixed selection shows none lit and the next tap sets them all alike.
  const ids = vs.map(keyOf).map(k => State.marks.highlights[k]);
  const shared = ids.every(x => x === ids[0]) ? ids[0] : null;

  const sw = $('#vb-colors'); sw.innerHTML='';
  HL.forEach(h => {
    const b = el('button'); b.style.background = h.css; b.title = h.name;
    if (shared===h.id) b.classList.add('on');
    b.onclick = () => setHighlight(shared===h.id ? null : h.id);
    sw.append(b);
  });

  // The concordance works on one verse at a time; say so by disabling it rather
  // than quietly acting on whichever verse happens to be first.
  const words = $('#vb-actions button[data-act="words"], .vb-actions button[data-act="words"]');
  if (words) words.disabled = topic ? !topicRefs().length : vs.length !== 1;

  bar.hidden = false;
}

function setHighlight(id){
  const topic = State.mode === 'topic';
  State.selected.forEach(v => {
    const k = topic ? topicKey(v) : vkey(curId(), curCh(), v);
    if (id) State.marks.highlights[k]=id; else delete State.marks.highlights[k];
    const node = topic ? $(`.unit[data-i="${v}"]`)
      : $(`#${inBible() ? 'bibleread-body' : 'read-body'} .verse[data-v="${v}"]`);
    if (node){ if(id) node.dataset.hl=id; else delete node.dataset.hl; }
  });
  saveMarks();
  showVerseBar();
}

function verseText(v, raw = false){
  if (inBible()){
    const ch = bibleChapterText(Bible.book, Bible.chapter);
    const t = ch ? (ch[String(v)] || '') : '';
    return raw ? t : shownText(Bible.book, Bible.chapter, v, t);
  }
  const ch = currentChapter(); return ch ? ch.verses[String(v)] : '';
}

const SUP = {'0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹'};
const sup = n => String(n).replace(/\d/g, d => SUP[d]);

/** Selected verses as one paragraph, each opened by a superscript number. */
function selectionText(){
  const vs = State.selected;
  if (vs.length === 1) return verseText(vs[0]);
  return vs.map(v => `${sup(v)} ${verseText(v)}`).join(' ');
}

function verseAction(act){
  if (State.mode === 'topic'){ topicAction(act); return; }
  const vs = State.selected;
  if (!vs.length) return;
  const first = vs[0];
  const ref = selectionRef();

  if (act==='bookmark'){
    // A bookmark is a place to return to, so it hangs on the first verse - but
    // it carries the whole range in its label.
    const i = State.marks.bookmarks.findIndex(b=>b.book===curId()&&b.chapter===curCh()&&b.verse===first);
    if (i>=0){ State.marks.bookmarks.splice(i,1); toast('Bookmark removed'); }
    else { State.marks.bookmarks.unshift({book:curId(),bookTitle:curTitle(),
             chapter:curCh(), verse:first, ref, note:'', at:Date.now()}); toast('Bookmarked'); }
    saveMarks(); reopenAt(first);
  }
  else if (act==='note') noteSheet(first, ref);
  else if (act==='copy'){
    const t = `${ref} — ${selectionText()} (WEB)`;
    navigator.clipboard?.writeText(t).then(
      ()=>toast(vs.length>1 ? `Copied ${vs.length} verses` : 'Copied'),
      ()=>toast('Could not copy'));
  }
  else if (act==='words'){ if (vs.length===1) wordsSheet(first, ref); }
  else if (act==='clear'){ setHighlight(null); hideVerseBar(); toast('Cleared'); }
}

function noteSheet(v, ref){
  const existing = State.marks.bookmarks.find(b=>b.book===curId()&&b.chapter===curCh()&&b.verse===v);
  sheet(ref, body => {
    const f = el('div','field');
    f.append(el('label',null,'Your note'));
    const ta = el('textarea'); ta.value = existing?existing.note:''; ta.placeholder='What did you see here?';
    f.append(ta); body.append(f);
    const b = el('button','primary','Save note');
    b.onclick = () => {
      let bm = existing;
      if (!bm){ bm = {book:curId(), bookTitle:curTitle(), chapter:curCh(),
                      verse:v, ref, note:'', at:Date.now()}; State.marks.bookmarks.unshift(bm); }
      bm.note = ta.value.trim(); bm.at = Date.now();
      bm.ref = ref;                 // keep the label in step with the range noted
      saveMarks(); closeSheet(); reopenAt(v); toast('Saved');
    };
    body.append(b);
  });
}

/* ── footnotes and reference lookup ───────────────────────────────────── */
function showFootnote(n){
  const noteLabel = n.kind==='mc' ? label2Note() : 'Cross-Reference';
  sheet(noteLabel, body => {
    body.append(el('span','kind'+(n.kind==='mc'?' mc':''), noteLabel));
    n.cites.forEach(c => {
      const h = el('p','cite');
      h.append(link(c.ref+' (WEB)', c.url)); body.append(h);
      body.append(el('p','vtext', c.text || 'See passage in context.'));
    });
    const why = el('p','why'); why.innerHTML = '<b>Why it connects:</b> '+esc(n.why);
    body.append(why);
  });
}

function showRef(ref){
  // look for the text anywhere in the installed pack's footnote citations
  let text=null;
  outer: for (const ch of State.book.chapters){
    for (const k in ch.footnotes) for (const n of ch.footnotes[k])
      for (const c of n.cites) if (c.ref===ref && c.text){ text=c.text; break outer; }
  }
  const m = ref.match(/^(.+?)\s+(\d+):/);
  const local = m && m[1]===State.book.title;
  sheet(ref, body => {
    body.append(el('p','vtext', text || 'This passage is not carried inside the installed book.'));
    const row = el('div','row');
    if (local){
      const b = el('button','ghost','Go to passage');
      b.onclick = () => { closeSheet(); openChapter(+m[2], +(ref.split(':')[1]||'').split(/[-–]/)[0]); };
      row.append(b);
    }
    const a = link('Open in BibleGateway',
      'https://www.biblegateway.com/passage/?search='+encodeURIComponent(ref)+'&version=WEB', 'ghost');
    a.style.textAlign='center'; a.style.textDecoration='none';
    row.append(a); body.append(row);
  });
}

/* ── words / concordance ──────────────────────────────────────────────── */

/* Strong's was written in 1890 and renders the divine name "Jehovah", never
   "Yahweh"; its transliterations are also full of diacritics (Yᵉhôvâh). This
   app speaks Yahweh and people type plain letters, so both sides of a search
   get flattened and a few names are given their modern equivalents. */
const DIACRITIC = {'ᵉ':'e','ᵊ':'e','ᵃ':'a','ᵒ':'o','ᵘ':'u','ⁱ':'i','ᵛ':'v',
                   'ʼ':'','ʻ':'','ʾ':'','ʿ':'','’':'','‘':'','´':'','`':'','ç':'s','Ç':'s'};
function flat(s){
  return String(s)
    .replace(/[ᵉᵊᵃᵒᵘⁱᵛʼʻʾʿ’‘´`çÇ]/g, c => DIACRITIC[c] ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    // Strong's spells long vowels with a glide - ʼĕlôhîym, shâlôwm, rûwach -
    // and writes the divine name with a J. Collapse both so that what a reader
    // actually types reaches the entry.
    .replace(/iy/g, 'i').replace(/ow/g, 'o').replace(/uw/g, 'u')
    .replace(/^j/, 'y').replace(/\bj/g, 'y');
}

const LEX_ALIAS = {
  yahweh:['jehovah'], yhwh:['jehovah'], yah:['jehovah','jah'],
  jehovah:['yahweh'], lord:['jehovah','adonai'],
  yahshua:['jesus','joshua'], yeshua:['jesus','joshua'], jesus:['yahshua'],
  elohim:['god'], eloah:['god'], adonai:['lord'],
  messiah:['christ','anointed'], christ:['messiah','anointed'],
  torah:['law'], shalom:['peace'], chesed:['mercy','kindness','lovingkindness'],
  ruach:['spirit','wind','breath'], nephesh:['soul','life'],
  shabbat:['sabbath'], pesach:['passover'], goyim:['nations','gentile'],
  satan:['adversary'], sheol:['grave','hell','pit'],
};

function expandQuery(q){
  const terms = new Set([q]);
  (LEX_ALIAS[q] || []).forEach(t => terms.add(t));
  for (const [k, vals] of Object.entries(LEX_ALIAS))
    if (vals.includes(q)) terms.add(k);
  return [...terms];
}
async function loadLex(){
  if (State.lex) return State.lex;
  try { State.lex = await (await fetch('packs/strongs.json')).json(); }
  catch(e){
    try { State.lex = await (await fetch('packs/strongs-core.json')).json(); }
    catch(e2){ State.lex = {entries:{}, index:{}, note:'No lexicon installed.'}; }
  }
  return State.lex;
}

function tagsFor(chapter, verse){
  const s = State.book.strongs || {};
  return s[chapter+':'+verse] || null;
}

async function wordsSheet(v, ref){
  const lex = await loadLex();
  const text = verseText(v, true);   // word tags count words in the installed text
  const words = text.split(/(\s+)/);
  const tags = inBible() ? (Bible.lxx || Bible.apoc ? null : await bibleTagsFor(Bible.book, Bible.chapter, v))
                         : tagsFor(State.chapter, v);
  sheet(ref, body => {
    body.append(el('p','hint', tags
      ? 'Tap an underlined word to open its Hebrew or Greek entry. Other words search the lexicon by meaning.'
      : inBible() && Bible.apoc
        ? 'The Hebrew and Greek word list covers the 66 books, so in the Apocrypha tapping searches the lexicon by meaning.'
      : inBible() && Bible.lxx
        ? 'The Hebrew and Greek word list follows the World English Bible wording, so in the Septuagint tapping searches the lexicon by meaning.'
      : inBible()
        ? 'The word list for this book could not be loaded, so tapping searches the lexicon by meaning.'
        : 'This book has no word-level tagging installed, so tapping searches the lexicon by meaning.'));
    body.append(wordLine(text, tags));
    // No tags here: offer the same verse in the WEB, where the words are tagged.
    if (!tags || !tags.length){
      const alt = webRefFor(v);
      if (alt){
        const b = el('button','ghost', `Hebrew & Greek words in ${alt.ref} (WEB)`);
        b.onclick = () => refWordsSheet(alt.ref, {note: alt.note});
        body.append(b);
      }
    }
  });
}

/* The WEB verse that matches the one on screen, when the screen has no tags.
   Septuagint Psalms move to their Hebrew number; Jeremiah from chapter 25 on is
   in a different order in the Greek, so it has no reliable match. */
function webRefFor(v){
  if (inBible()){
    if (Bible.apoc) return null;
    if (Bible.lxx){
      if (Bible.book === 'Jeremiah' && Bible.chapter >= 25) return null;
      if (Bible.book === 'Psalms'){
        const heb = String(hebrewPsalm(Bible.chapter)).split('–')[0];
        return {ref: `Psalms ${heb}:${v}`, note: 'Psalm verse numbers can differ by one between the Greek and the Hebrew. Check that this is the same verse.'};
      }
      return {ref: `${Bible.book} ${Bible.chapter}:${v}`, note: 'These are the Hebrew words behind the World English Bible wording of this verse, not the Greek of the Septuagint.'};
    }
    return null;
  }
  const title = State.book && State.book.title;
  if (title && scriptureCache && canonBook(title, scriptureCache.books))
    return {ref: `${canonBook(title, scriptureCache.books)} ${State.chapter}:${v}`};
  return null;
}

/* One verse as tappable words: tagged words open their Hebrew or Greek entry,
   the rest search the lexicon by meaning. tags are [wordIndex, Strong's] pairs
   counted over the raw WEB text. */
function wordLine(text, tags){
  const p = el('p','vtext');
  let wi = -1;
  String(text).split(/(\s+)/).forEach(tok => {
    if (/^\s+$/.test(tok)){ p.append(document.createTextNode(tok)); return; }
    wi++;
    const clean = tok.replace(/[^A-Za-z'-]/g,'');
    const span = el('span','w', tok);
    const tag = tags && tags.find(t => t[0]===wi);
    if (tag) span.classList.add('tag');
    if (clean) span.onclick = () => tag ? showStrong(tag[1]) : lexSearch(clean, true);
    p.append(span);
  });
  return p;
}

/* Hebrew and Greek words for any reference, wherever it shows in the app: a
   passage popup, a handout, a devotional, a Kingdom Ask source. The words come
   from the World English Bible and its word tags, verse by verse. */
const WORDS_MAX = 12;
async function refWordsSheet(ref, opts = {}){
  const m = String(ref).match(/^(.+?)\s+(\d{1,3})(?::(.+))?$/);
  const s = await loadScripture();
  if (!s) return toast('Install the World English Bible first (Read the Bible)');
  const book = m && canonBook(m[1], s.books);
  const ch = book && s.books[book][String(m[2])];
  if (!ch) return toast(`${ref} isn't in the World English Bible`);
  const chNum = +m[2];
  let nums = verseNums(m[3]);
  if (!nums.length) nums = Object.keys(ch).map(Number).sort((x,y) => x-y);
  nums = nums.filter(v => ch[String(v)]);
  const shown = nums.slice(0, WORDS_MAX);
  await loadLex();
  const tags = await Promise.all(shown.map(v => bibleTagsFor(book, chNum, v).catch(() => null)));
  sheet(opts.title || `${ref}: Hebrew & Greek`, body => {
    if (opts.note) body.append(el('p','hint', opts.note));
    body.append(el('p','hint', tags.some(t => t && t.length)
      ? 'Tap an underlined word to open its Hebrew or Greek entry. Other words search the lexicon by meaning.'
      : 'The word list for this book could not be loaded, so tapping searches the lexicon by meaning.'));
    shown.forEach((v, i) => {
      if (shown.length > 1) body.append(el('p','kicker words-vn', `${book} ${chNum}:${v}`));
      body.append(wordLine(ch[String(v)], tags[i]));
    });
    if (nums.length > shown.length){
      const more = el('button','ghost', `Open ${book} ${chNum} for the rest`);
      more.onclick = () => { closeSheet(); openBibleChapter(book, chNum, {verse: nums[shown.length], text: 'web'}); };
      body.append(more);
    }
    body.append(el('p','hint','World English Bible'));
  });
}

/* Every reference inside the selected paragraphs of a handout or devotional. */
function topicRefs(){
  const refs = [];
  State.selected.forEach(i => $$(`.unit[data-i="${i}"] a.reflink[data-ref]`)
    .forEach(a => { if (!refs.includes(a.dataset.ref)) refs.push(a.dataset.ref); }));
  return refs;
}
function pickRefWords(refs){
  if (refs.length === 1) return refWordsSheet(refs[0]);
  sheet('Hebrew & Greek', body => {
    body.append(el('p','hint','Which passage?'));
    refs.forEach(r => {
      const b = el('button','ghost', r);
      b.onclick = () => refWordsSheet(r);
      body.append(b);
    });
  });
}

async function showStrong(num){
  const lex = await loadLex();
  const e = lex.entries[num];
  sheet(num, body => {
    if (!e){ body.append(el('p','hint', `No entry for ${num} in the installed lexicon.`)); return; }
    const head = el('div','lexhead');
    head.append(el('span','lexlemma', e.lemma||''),
                el('span','lextr', e.translit||''),
                el('span','lexnum', num));
    body.append(head);
    if (e.pron) body.append(el('p','hint','Pronounced '+e.pron));
    if (e.pos)  body.append(el('p','hint', e.pos));
    if (e.gloss) body.append(el('p','vtext', e.gloss));
    if (e.def)   body.append(el('p',null, e.def));
    if (e.derivation) body.append(el('p','why', e.derivation));
    if (scriptureInstalled()){
      const where = el('div','row');
      if (inBible() && Bible.book){
        const inBook = el('button','ghost', `Where it’s used in ${Bible.book}`);
        inBook.onclick = () => wordUsesSheet(num, [Bible.book]);
        where.append(inBook);
      }
      const all = el('button','ghost','Every verse in the Bible');
      all.onclick = () => wordUsesSheet(num, null);
      where.append(all);
      body.append(where);
    }
    const b = el('button','primary','Search the lexicon for this number');
    b.onclick = () => { closeSheet(); go('lex'); $('#lex-q').value = num; runLexSearch(); };
    body.append(b);
  });
}

function lexSearch(term, openView){
  if (openView){ closeSheet(); go('lex'); }
  $('#lex-q').value = term; runLexSearch();
}

async function runLexSearch(){
  const lex = await loadLex();
  const q = $('#lex-q').value.trim().toLowerCase();
  const lang = ($('#lex-scope button.on')||{}).dataset?.lang || 'all';
  const box = $('#lex-results'); box.innerHTML='';
  if (!q){ $('#lex-count').textContent = `${Object.keys(lex.entries).length} entries installed.`; return; }

  const terms = expandQuery(q).map(flat);
  const hits=[];
  for (const num in lex.entries){
    if (lang!=='all' && num[0]!==lang) continue;
    const e = lex.entries[num];
    const tr = flat(e.translit||''), gl = flat(e.gloss||''), df = flat(e.def||'');
    const hay = `${num.toLowerCase()} ${e.lemma||''} ${tr} ${gl} ${df}`;
    const term = terms.find(t => hay.includes(t));
    if (term){
      let score = 0;
      if (num.toLowerCase()===term) score+=100;
      if (tr===term) score+=60;
      else if (tr.startsWith(term)) score+=40;
      // The usage list is what the word is actually translated as, so a whole-word
      // hit there outranks the definition. berith's definition never says
      // "covenant" - its usage list does, and that is the entry people want.
      if (new RegExp('\\b'+term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b').test(df)) score+=30;
      if (gl.includes(term)) score+=12;
      if (term!==flat(q)) score-=5;          // matched via an alias
      // Strong's capitalises proper names, so "Cheçed, an Israelite" is a person
      // and "chêçêd" is loving kindness. Demote the people firmly.
      if (/^[A-Z]/.test(e.translit||'')) score-=30;
      hits.push({num, e, score});
    }
  }
  hits.sort((a,b)=>b.score-a.score || a.num.localeCompare(b.num));
  $('#lex-count').textContent = hits.length ? `${hits.length} entries` : 'No entries match.';
  hits.slice(0,200).forEach(h => {
    const r = el('div','res');
    r.append(el('p','ref', `${h.num} · ${h.e.translit||''}`));
    const p = el('p'); p.innerHTML = `<strong>${esc(h.e.lemma||'')}</strong> — ${esc(h.e.gloss||'')}`;
    r.append(p);
    if (h.e.def) r.append(el('p','sub', h.e.def.slice(0,180)));
    r.onclick = () => showStrong(h.num);
    box.append(r);
  });
  if (!hits.length && lex.note) box.append(el('p','empty', lex.note));
}

/* ── search ───────────────────────────────────────────────────────────────
   The open book is searched as it always was. The handouts are searched too,
   always: they are inside the app, they never have to be installed, and
   somebody typing "Yom Teruah" should find it whether or not a book happens to
   be open. */
function runSearch(){
  const q = $('#q').value.trim();
  const scope = ($('#search-scope button.on')||{}).dataset?.scope || 'all';
  const box = $('#search-results'); box.innerHTML='';
  if (q.length < 2){ $('#search-count').textContent=''; return; }

  const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'), 'ig');
  const hits=[];

  if (State.book){
    for (const ch of State.book.chapters){
      if (scope!=='study'){
        for (const v in ch.verses){
          const t = ch.verses[v];
          if (t.match(rx)) hits.push({kind:'verse', ch:ch.num, v:+v, text:t});
          rx.lastIndex=0;
        }
      }
      if (scope!=='verses'){
        ch.intro.forEach(p => { if (p.match(rx)) hits.push({kind:'Introduction', ch:ch.num, text:p}); rx.lastIndex=0; });
        ch.keyNotes.forEach(n => { if (n.match(rx)) hits.push({kind:'Key note', ch:ch.num, text:n}); rx.lastIndex=0; });
      }
      if (hits.length>400) break;
    }
  }

  if (scope!=='verses'){
    outer:
    for (const t of State.topics){
      for (const sec of t.sections) for (const b of sec.blocks){
        const text = blockText(b);
        if (text.match(rx)) hits.push({kind:'topic', topic:t, k:b.k, text,
          label:`${t.title} · ${sec.heading || sec.kicker || 'Topic study'}`});
        rx.lastIndex=0;
        if (hits.length>500) break outer;
      }
    }
  }

  if (!hits.length && !State.book && !State.topics.length){
    box.append(el('p','empty','Open a book first.')); return;
  }
  $('#search-count').textContent = hits.length ? `${hits.length} result${hits.length>1?'s':''}` : 'Nothing found.';
  hits.slice(0,200).forEach(h => {
    const r = el('div','res');
    r.append(el('p','ref',
      h.kind==='topic' ? h.label
      : h.kind==='verse' ? `${State.book.title} ${h.ch}:${h.v}`
      : `${State.book.title} ${h.ch} · ${h.kind}`));
    const p = el('p');
    p.innerHTML = esc(h.text).replace(new RegExp(rx.source,'ig'), m=>`<mark>${m}</mark>`);
    r.append(p);
    r.onclick = h.kind==='topic'
      ? () => openTopicAt(topicBookId(h.topic.id), h.k)
      : () => openChapter(h.ch, h.v||null);
    box.append(r);
  });
}

/* ── marks view ───────────────────────────────────────────────────────────
   A mark belongs either to a book, keyed by chapter and verse, or to a topic
   study, keyed by the paragraph's own key. The id says which, and everything
   else here is the same list it always was. */
function markTitle(id){
  if (isBibleId(id)) return (bibleBookOf(id) || id) + (isLxxId(id) ? ' (LXX)' : isApocId(id) ? ' (Apocrypha)' : '');
  const t = topicOf(id);
  if (t) return t.title;
  const p = State.packs[id];
  return p ? p.title : id;
}
function markText(id, c, v){
  if (isBibleId(id)){
    const b = bibleBookOf(id);
    const ch = b && bibleChapterText(b, c, isApocId(id) ? 'apoc' : isLxxId(id));
    return shownText(b, c, v, (ch && ch[String(v)]) || '');
  }
  const t = topicOf(id);
  if (t){
    for (const s of t.sections) for (const b of s.blocks)
      if (b.k === v) return blockText(b);
    return 'This study has been revised since the mark was made.';
  }
  return (State.packs[id]?.chapters.find(ch => ch.num === +c)?.verses[String(v)]) || '';
}
async function openMark(id, c, v){
  if (isTopicId(id)) return openTopicAt(id, v);
  if (isBibleId(id)){
    await loadScripture();
    if (isApocId(id)){
      const b = bibleBookOf(id);
      return b ? openApocChapter(b, +c, {verse:+v}) : null;
    }
    if (isLxxId(id)){
      await loadLxx();
      const b = bibleBookOf(id);
      return b ? openBibleChapter(b, +c, {verse:+v, text:'lxx'}) : toast('Install the Septuagint first');
    }
    const b = bibleBookOf(id);
    return b ? openBibleChapter(b, +c, {verse:+v, text:'web'}) : toast('Install the World English Bible first');
  }
  if (State.book?.id !== id) await openBook(id, true);
  openChapter(+c, +v);
}

function renderMarks(){
  // Bible marks read their text from the stored Bible, so load it once first
  if (!scriptureCache && scriptureInstalled()){ loadScripture().then(() => scriptureCache && renderMarks()); }
  if (!lxxCache && lxxInstalled()){ loadLxx().then(() => lxxCache && renderMarks()); }
  apocMarkedBooks().filter(b => !apocCache[b]).forEach(b => apocFromDevice(b).then(ch => ch && renderMarks()));
  const tab = ($('#marks-tabs button.on')||{}).dataset?.tab || 'bookmarks';
  const box = $('#marks-body'); box.innerHTML='';
  if (tab==='bookmarks'){
    const list = State.marks.bookmarks;
    if (!list.length){ box.append(el('p','empty','No bookmarks yet. Tap a verse or a paragraph, then Bookmark.')); return; }
    list.forEach((b,i) => {
      const r = el('div','res');
      r.append(el('p','ref', b.ref));
      const t = markText(b.book, b.chapter, b.verse);
      if (t) r.append(el('p',null, t.slice(0,180) + (t.length>180?'…':'')));
      if (b.note) r.append(el('p','sub','Note: '+b.note));
      r.onclick = () => openMark(b.book, b.chapter, b.verse);
      r.oncontextmenu = e => { e.preventDefault(); State.marks.bookmarks.splice(i,1); saveMarks(); renderMarks(); toast('Removed'); };
      box.append(r);
    });
  } else {
    const keys = Object.keys(State.marks.highlights);
    if (!keys.length){ box.append(el('p','empty','No highlights yet. Tap a verse or a paragraph, then choose a colour.')); return; }
    keys.sort((a,b)=>{ const [ab,ac,av]=a.split(':'), [bb,bc,bv]=b.split(':');
      return ab.localeCompare(bb) || (ac-bc) || String(av).localeCompare(String(bv)); });
    keys.forEach(k => {
      const [book, c, v] = k.split(':');
      const r = el('div','res');
      const swatch = HL.find(h=>h.id===State.marks.highlights[k]);
      r.style.borderLeft = '5px solid ' + (swatch ? swatch.css : 'var(--rule)');
      r.append(el('p','ref', isTopicId(book) ? markTitle(book) : `${markTitle(book)} ${c}:${v}`));
      const t = markText(book, c, v) || '(book not installed)';
      r.append(el('p',null, t.slice(0,200) + (t.length>200?'…':'')));
      r.onclick = () => openMark(book, c, v);
      r.oncontextmenu = e => { e.preventDefault(); delete State.marks.highlights[k]; saveMarks(); renderMarks(); };
      box.append(r);
    });
  }
}

function exportMarks(){
  const blob = new Blob([JSON.stringify(State.marks,null,1)], {type:'application/json'});
  const a = el('a'); a.href = URL.createObjectURL(blob);
  a.download = 'kingdom-life-marks.json'; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 4000);
  toast('Exported');
}
function importMarks(){
  const inp = el('input'); inp.type='file'; inp.accept='application/json';
  inp.onchange = () => {
    const f = inp.files[0]; if(!f) return;
    const fr = new FileReader();
    fr.onload = () => {
      try {
        const d = JSON.parse(fr.result);
        State.marks.highlights = Object.assign({}, State.marks.highlights, d.highlights||{});
        const seen = new Set(State.marks.bookmarks.map(b=>b.book+':'+b.chapter+':'+b.verse));
        (d.bookmarks||[]).forEach(b => { if(!seen.has(b.book+':'+b.chapter+':'+b.verse)) State.marks.bookmarks.push(b); });
        saveMarks(); renderMarks(); toast('Marks merged');
      } catch(e){ toast('That file could not be read'); }
    };
    fr.readAsText(f);
  };
  inp.click();
}

/* ── sheet ────────────────────────────────────────────────────────────── */
function sheet(title, fill){
  $('#sheet-title').textContent = title;
  const body = $('#sheet-body'); body.innerHTML='';
  fill(body);
  // passage popups get the A- / A+ size buttons, other sheets do not
  $('#sheet-size').hidden = !body.querySelector('.vtext');
  $('#sheet').hidden = false;
}
function closeSheet(){ $('#sheet').hidden = true; }

function settingsSheet(){
  sheet('Reading', body => {
    const themes = el('div','seg');
    [['light','Light'],['sepia','Sepia'],['dark','Dark']].forEach(([id,name]) => {
      const b = el('button',null,name);
      if (State.prefs.theme===id) b.classList.add('on');
      b.onclick = () => { State.prefs.theme=id; savePrefs(); applyPrefs();
        $$('button',themes).forEach(x=>x.classList.remove('on')); b.classList.add('on'); };
      themes.append(b);
    });
    body.append(el('p','hint','Theme'), themes);

    const mk = (label, key, min, max, stepv) => {
      const wrap = el('div','opt');
      wrap.append(el('span',null,label));
      const ctl = el('div','row'); ctl.style.marginTop='0';
      const minus = el('button','ghost','−'), plus = el('button','ghost','+');
      minus.onclick = () => { State.prefs[key]=Math.max(min, +(State.prefs[key]-stepv).toFixed(2)); savePrefs(); applyPrefs(); };
      plus.onclick  = () => { State.prefs[key]=Math.min(max, +(State.prefs[key]+stepv).toFixed(2)); savePrefs(); applyPrefs(); };
      ctl.append(minus, plus); wrap.append(ctl); return wrap;
    };
    body.append(mk('Text size','size',15,26,1));
    body.append(mk('Line spacing','lh',1.3,2.1,0.06));
    body.append(mk('Popup text size','pop',14,34,2));

    [['showFn','Show footnote markers'],['dropcap','Drop capitals']].forEach(([k,label]) => {
      const o = el('div','opt'); o.append(el('span',null,label));
      const b = el('button','ghost', State.prefs[k]?'On':'Off');
      b.onclick = () => { State.prefs[k]=!State.prefs[k]; savePrefs(); b.textContent=State.prefs[k]?'On':'Off';
        if (State.chapter) openChapter(State.chapter); };
      o.append(b); body.append(o);
    });

    body.append(el('p','hint','Scripture is the World English Bible, public domain. Study content © Kingdom Life.'));
  });
}

/* ── chapter picker ───────────────────────────────────────────────────── */
function chapterSheet(){
  if (State.view === 'bibleread') return bibleChapterSheet(Bible.book);
  sheet('Chapters', body => {
    const g = el('div','grid');
    State.book.chapters.forEach(ch => {
      const b = el('button',null,String(ch.num));
      if (ch.num===State.chapter) b.classList.add('here');
      else if (readMarker(State.book.id, ch.num)) b.classList.add('read');
      b.onclick = () => { closeSheet(); openChapter(ch.num); };
      g.append(b);
    });
    body.append(g);
  });
}


/* ── Topic Studies ────────────────────────────────────────────────────────
   The teaching handouts, read here rather than printed.

   They are not books, so they are not packs: there are no chapters, no verse
   numbers, and nothing to install. What they do share with the books is the
   part that matters - a reference you can tap, a paragraph you can colour, and
   a note of your own on any of it - so all of that is reused rather than
   rebuilt, and a handout's marks sit alongside a book's in Marks.

   A mark on a handout hangs on a key made from the paragraph's own words
   rather than its position, which is why correcting a typo in section two does
   not move somebody's highlight in section nine. */

const TOPIC_PREFIX = 't-';
const topicBookId  = id => TOPIC_PREFIX + id;
const isTopicId    = id => String(id).startsWith(TOPIC_PREFIX);
const topicOf      = id => State.topics.find(t => topicBookId(t.id) === id);

/* The handouts ship inside the app, so this is a local read and the Library
   has them before the first paint. A failure here costs the section and
   nothing else. */
async function loadTopics(){
  try {
    const d = await (await fetch('topics.json', {cache:'no-store'})).json();
    State.topics = Array.isArray(d && d.topics) ? d.topics : [];
    try {
      const v = await (await fetch('devotional.json', {cache:'no-store'})).json();
      DEVOTIONAL.days = Array.isArray(v && v.days) ? v.days : [];
      State.topics = State.topics.concat(DEVOTIONAL.days);
    } catch(e){ DEVOTIONAL.days = []; console.warn('devotional unavailable', e); }
    try {
      const a = await (await fetch('armor.json', {cache:'no-store'})).json();
      ARMOR.days = Array.isArray(a && a.days) ? a.days : [];
      State.topics = State.topics.concat(ARMOR.days);
    } catch(e){ ARMOR.days = []; console.warn('armor devotional unavailable', e); }
  } catch(e){
    State.topics = [];
    console.warn('topic studies unavailable', e);
  }
}

/* Where this handout lives on the web, taken from the PDF's own address rather
   than hard-coded, so the domain is set in one place - the build - and the
   Android app shares the same links as the website. */
const topicSite = t => String(t.pdfUrl || '').replace(/handouts\/.*$/, '');
const topicUrl  = t => topicSite(t) + '#topic/' + t.id;

function blockText(b){
  if (b.t === 'l')   return (b.items || []).join('  ');
  if (b.t === 'tbl') return (b.rows || []).map(r => `${r.topic}: ${r.v}`).join('  ');
  return [b.title, b.v].filter(Boolean).join(' — ');
}

/* ── the scripture store ──────────────────────────────────────────────── */
let scriptureCache = null;

async function loadScripture(){
  if (scriptureCache) return scriptureCache;
  const v = await DB.get(SCRIPTURE.id);
  if (v && v.books) scriptureCache = v;
  return scriptureCache;
}

function scriptureInstalled(){
  return State.installed.includes(SCRIPTURE.id);
}

/** The book name as the text spells it, or null if there is no such book. */
function canonBook(name, books){
  const want = String(name || '').trim().replace(/\s+/g, ' ');
  if (books[want]) return want;
  const alias = BOOK_ALIASES[want.toLowerCase()];
  if (alias && books[alias]) return alias;
  const hit = Object.keys(books).find(b => b.toLowerCase() === want.toLowerCase());
  return hit || null;
}

/** Verse text for a reference, or '' if the scripture text cannot supply it. */
async function scriptureText(book, chNum, nums){
  const s = await loadScripture();
  if (!s) return '';
  const name = canonBook(book, s.books);
  if (!name) return '';
  const ch = s.books[name][String(chNum)];
  if (!ch) return '';
  const want = nums.length ? nums : Object.keys(ch).map(Number).sort((a,b)=>a-b);
  return want.map(v => ch[String(v)] ? `${sup(v)} ${ch[String(v)]}` : '')
             .filter(Boolean).join(' ');
}

async function installScripture(btn){
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Downloading…';
  try {
    const r = await fetch(SCRIPTURE.url, {cache:'no-store'});
    if (!r.ok) throw new Error('the download failed (HTTP ' + r.status + ')');
    const data = await r.json();
    if (!data || !data.books || !data.books.Genesis)
      throw new Error('that file is not the scripture text');

    await DB.put(SCRIPTURE.id, data);
    scriptureCache = data;
    if (!State.installed.includes(SCRIPTURE.id)) State.installed.push(SCRIPTURE.id);
    LS.set('installed', State.installed);
    State.versions[SCRIPTURE.id] = data.version || 1;
    toast('Scripture text installed');
    renderLibrary();
  } catch(e){
    btn.disabled = false; btn.textContent = label;
    toast('Install failed — ' + e.message);
  }
}

function confirmRemoveScripture(){
  sheet(SCRIPTURE.title, body => {
    body.append(el('p',null,
      'Remove the scripture text? Passage popups inside the handouts go back to ' +
      'opening on the web. Your highlights and bookmarks are not touched.'));
    const b = el('button','primary','Remove scripture text');
    b.onclick = async () => {
      await DB.del(SCRIPTURE.id);
      State.installed = State.installed.filter(i => i !== SCRIPTURE.id);
      LS.set('installed', State.installed);
      scriptureCache = null;
      closeSheet(); renderLibrary(); toast('Removed');
    };
    body.append(b);
  });
}

/* Its own card above the books, because it is not a study and should not be
   read like one. */
function renderScriptureCard(){
  const box = $('#scripture-card');
  if (!box) return;
  box.innerHTML = '';
  const c = el('div','card');
  c.append(el('i','spine'));
  const m = el('div','meta');
  m.append(el('h4', null, SCRIPTURE.title));
  if (scriptureInstalled()){
    m.append(el('p', null, '66 books · 31,098 verses · read offline'));
    m.append(el('p','badge','Passage popups and verse search read from this'));
    c.append(m);
    const rd = el('button','go solid','Read');
    rd.onclick = () => go('bible');
    c.append(rd);
    const s = el('button','go','Search');
    s.onclick = scriptureSearchSheet;
    c.append(s);
    const b = el('button','go','Remove');
    b.onclick = confirmRemoveScripture;
    c.append(b);
  } else {
    m.append(el('p', null,
      `Every passage the handouts cite, plus verse search, offline · ${(SCRIPTURE.bytes/1048576).toFixed(1)} MB download`));
    c.append(m);
    const b = el('button','go solid','Install');
    b.onclick = () => installScripture(b);
    c.append(b);
  }
  box.append(c);
}

/* ── search the scripture text ────────────────────────────────────────────
   Type a phrase ("the word was with God") or a few words and get the verses
   that say it, straight out of the installed World English Bible. Exact
   phrases come first, then verses that have every key word, so a remembered
   line finds its verse even when the wording is only half right. Tapping a
   result opens it in the normal passage popup. Works with no signal. */
const SEARCH_STOP = new Set(('a an the and or but of to in on at for with by from is are ' +
  'was were be been it this that these those what where which who how does do did say ' +
  'says said about me my i you your we our us there any can could would should shall ' +
  'will he she they his her their him them not no so as if then than').split(' '));
let scriptureIndex = null;
let lastScriptureSearch = '';   // kept so coming back from a verse shows the same results

const searchWords = t => (String(t).toLowerCase().replace(/[‘’]/g, "'")
  .match(/[a-z0-9']+/g) || []).map(w => w.replace(/^'+|'+$/g, '')).filter(Boolean);

async function buildScriptureIndex(){
  if (scriptureIndex) return scriptureIndex;
  const s = await loadScripture();
  if (!s) return null;
  const out = [];
  for (const book of Object.keys(s.books)){
    const chs = s.books[book];
    for (const c of Object.keys(chs).sort((a,b) => a-b)){
      const vs = chs[c];
      for (const v of Object.keys(vs).sort((a,b) => a-b)){
        const words = searchWords(vs[v]);
        out.push({ ref: `${book} ${c}:${v}`, text: vs[v],
                   flat: ' ' + words.join(' ') + ' ', set: new Set(words) });
      }
    }
  }
  scriptureIndex = out;
  return out;
}

function searchScripture(index, query, limit = 60){
  const seq  = searchWords(query);
  const keys = [...new Set(seq.filter(w => !SEARCH_STOP.has(w) && w.length > 1))];
  if (!seq.length) return { hits: [], keys, partial: false };
  const phrase = ' ' + seq.join(' ') + ' ';
  const scored = [];
  for (const it of index){
    let score = 0;
    if (seq.length > 1 && it.flat.includes(phrase)) score += 1000;
    let have = 0;
    for (const k of keys) if (it.set.has(k)) have++;
    if (keys.length && have === keys.length) score += 100;
    score += have * 3;
    if (seq.length === 1 && it.set.has(seq[0])) score += 100;
    if (score) scored.push([score, it]);
  }
  scored.sort((a, b) => b[0] - a[0]);          // stable: ties stay in Bible order
  let hits = scored.filter(s => s[0] >= 100);
  const partial = !hits.length;
  if (partial) hits = scored.filter(s => s[0] >= Math.max(3, (scored[0] || [0])[0]));
  return { hits: hits.slice(0, limit).map(s => s[1]), total: hits.length, keys, partial };
}

/* The verse with the searched words picked out. Built from text nodes, never
   innerHTML, so nothing in the text can be read as markup. */
function markedVerse(text, keys){
  const p = el('p', 'vtext');
  if (!keys.length){ p.textContent = text; return p; }
  const esc = k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b(${keys.map(esc).join('|')})\\b`, 'gi');
  let last = 0, m;
  const norm = text.replace(/’/g, "'");
  while ((m = re.exec(norm))){
    if (m.index > last) p.append(document.createTextNode(text.slice(last, m.index)));
    const b = el('b', null, text.slice(m.index, m.index + m[0].length));
    b.style.background = 'var(--band)';
    p.append(b);
    last = m.index + m[0].length;
  }
  if (last < text.length) p.append(document.createTextNode(text.slice(last)));
  return p;
}

function scriptureSearchSheet(){
  sheet('Search Scripture', async body => {
    const inp = el('input');
    inp.type = 'search';
    inp.placeholder = 'A phrase or a few words, e.g. the word was with God';
    inp.setAttribute('enterkeyhint', 'search');
    Object.assign(inp.style, { width:'100%', boxSizing:'border-box', padding:'12px',
      fontSize:'16px', border:'1px solid var(--rule)', borderRadius:'10px',
      background:'transparent', color:'inherit' });
    const status = el('p', 'hint', 'Searching all 66 books of the World English Bible.');
    const list = el('div');
    body.append(inp, status, list);

    const index = await buildScriptureIndex();
    if (!index){ status.textContent = 'Install the World English Bible first.'; return; }

    let timer = null;
    const run = () => {
      const q = inp.value.trim();
      lastScriptureSearch = q;
      list.innerHTML = '';
      // a typed reference just opens that passage
      const ref = q.match(/^((?:[1-3]\s*)?[A-Za-z][A-Za-z ]*?)\s+(\d{1,3})(?::[\d,\s-]+)?$/);
      if (ref && canonBook(ref[1], scriptureCache.books)){
        const b = el('button', 'ghost', 'Open ' + q);
        b.onclick = () => showPassage(q.replace(/^(\d)\s*/, '$1 '));
        list.append(b);
      }
      if (q.length < 3){ status.textContent = 'Type at least 3 letters.'; return; }
      const r = searchScripture(index, q);
      if (!r.hits.length){ status.textContent = 'No verses found. Try fewer or different words.'; return; }
      status.textContent = (r.partial ? 'No exact match. Closest verses: ' : '') +
        (r.total > r.hits.length ? `Showing ${r.hits.length} of ${r.total} verses` :
         `${r.hits.length} verse${r.hits.length === 1 ? '' : 's'}`);
      for (const it of r.hits){
        const row = el('div');
        Object.assign(row.style, { padding:'10px 2px', borderBottom:'1px solid var(--rule)',
          cursor:'pointer' });
        const h = el('p', null, it.ref);
        Object.assign(h.style, { margin:'0 0 4px', fontWeight:'700', color:'var(--navy)' });
        const v = markedVerse(it.text, r.keys);
        v.style.margin = '0';
        row.append(h, v);
        row.onclick = () => {
          const m = State.view === 'bibleread' && it.ref.match(/^(.+) (\d+):(\d+)$/);
          if (m){ closeSheet(); openBibleChapter(m[1], +m[2], {verse:+m[3]}); }
          else showPassage(it.ref);
        };
        list.append(row);
      }
    };
    inp.oninput = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
    inp.onkeydown = e => { if (e.key === 'Enter'){ clearTimeout(timer); run(); inp.blur(); } };
    if (lastScriptureSearch){ inp.value = lastScriptureSearch; run(); }
    else setTimeout(() => inp.focus(), 50);
  });
}

/* ── the Further Study screen ─────────────────────────────────────────── */
function renderTopics(){
  const box = $('#topic-sections');
  if (!box) return;
  box.innerHTML = '';
  if (!State.topics.length){
    box.append(el('p','empty','No topic studies in this build.'));
    return;
  }

  const byId   = Object.fromEntries(State.topics.map(t => [t.id, t]));
  // the prayers and testimonies have their own screens; keep them off this one
  const placed = new Set([...PRAYER_TOPICS, ...TESTIMONY_TOPICS]);
  DEVOTIONAL.days.forEach(d => placed.add(d.id));
  ARMOR.days.forEach(d => placed.add(d.id));
  const groups = TOPIC_SECTIONS.map(([name, ids]) => {
    const list = ids.map(id => byId[id]).filter(Boolean);
    list.forEach(t => placed.add(t.id));
    return [name, list];
  });

  // anything the grouping does not know about is still reachable
  const rest = State.topics.filter(t => !placed.has(t.id));
  if (rest.length) groups.push(['More studies', rest]);

  /* Each section folds. They start closed so the screen reads as a short
     table of contents, and whichever ones a reader opens stay open the next
     time (kept on this device), so coming back from a study lands them where
     they were. */
  const openKey = 'topics:openSections';
  let open;
  try { open = new Set(JSON.parse(localStorage.getItem(openKey) || '[]')); }
  catch(e){ open = new Set(); }
  const saveOpen = () => { try { localStorage.setItem(openKey, JSON.stringify([...open])); } catch(e){} };

  groups.forEach(([name, list]) => {
    if (!list.length) return;
    const sec = document.createElement('details');
    sec.className = 'topic-sec';
    if (open.has(name)) sec.open = true;
    const sum = document.createElement('summary');
    sum.className = 'rule';
    sum.append(el('span', null, name), el('span','topic-sec-count', String(list.length)));
    sec.append(sum);
    const cards = el('div','cards');
    list.forEach(t => cards.append(topicCard(t)));
    sec.append(cards);
    sec.addEventListener('toggle', () => {
      sec.open ? open.add(name) : open.delete(name);
      saveOpen();
    });
    box.append(sec);
  });
}

/* ── the Prayers & Deliverance screen ─────────────────────────────────
   Same cards as Further Study, on their own screen. A prayer someone
   prays out loud is a different thing from a teaching handout. */
function renderPrayers(){
  const box = $('#prayer-sections');
  if (!box) return;
  box.innerHTML = '';
  const byId = Object.fromEntries(State.topics.map(t => [t.id, t]));
  const list = PRAYER_TOPICS.map(id => byId[id]).filter(Boolean);
  if (!list.length){
    box.append(el('p','empty','No prayers in this build.'));
    return;
  }
  const cards = el('div','cards');
  list.forEach(t => cards.append(topicCard(t)));
  box.append(cards);
}

/* ── the Testimonies screen ─────────────────────────────────
   Same cards as Further Study, on their own screen. */
function renderTestimonies(){
  const box = $('#testimony-sections');
  if (!box) return;
  box.innerHTML = '';
  const byId = Object.fromEntries(State.topics.map(t => [t.id, t]));
  const list = TESTIMONY_TOPICS.map(id => byId[id]).filter(Boolean);
  if (!list.length){
    box.append(el('p','empty','No testimonies in this build.'));
    return;
  }
  const cards = el('div','cards');
  list.forEach(t => cards.append(topicCard(t)));
  box.append(cards);
}

function topicCard(t){
  const c = el('div','card');
  c.append(el('i','spine'));
  const m = el('div','meta');
  m.append(el('h4', null, t.title));
  if (t.subtitle) m.append(el('p','topic-sub-line', t.subtitle));
  m.append(el('p', null,
    `${t.sections.length} parts \u00b7 about ${t.minutes} min \u00b7 PDF ${Math.round(t.pdfBytes/1024)} KB`));
  const mateId = TOPIC_COMPANION[t.id];
  const mate   = mateId && State.topics.find(x => x.id === mateId);
  if (mate) m.append(el('p','companion', 'Companion study: ' + mate.title));
  c.append(m);
  const b = el('button','go solid','Read');
  b.onclick = () => openTopic(t.id);
  c.append(b);
  return c;
}

/* ── Free printables ─────────────────────────────────────────────────────
   Tract cards, pamphlets and outreach cards for anyone to print and give away.
   Listed in handouts/printables/index.json beside the PDFs, so adding one is a
   PDF plus one entry there. Fetched like the study guides, not bundled. The
   PDF opens through outLink, the same way the guide PDFs do. */
let PrintablesCache;
async function loadPrintables(){
  if (PrintablesCache !== undefined) return PrintablesCache;
  let data = null;
  try {
    const r = await fetch('handouts/printables/index.json', {cache:'no-store'});
    if (r.ok) data = await r.json();
  } catch (e) { data = null; }
  PrintablesCache = data;
  return data;
}

async function renderPrintables(){
  const box = $('#printable-sections');
  if (!box) return;
  box.innerHTML = '';
  box.append(el('p','empty','Loading printables...'));
  const data = await loadPrintables();
  const list = (data && data.items) || [];
  box.innerHTML = '';
  if (!list.length){
    box.append(el('p','empty','No printables yet, or no connection to load the list.'));
    return;
  }
  const groups = [];
  list.forEach(p => {
    let g = groups.find(x => x.name === p.group);
    if (!g) groups.push(g = {name: p.group, items: []});
    g.items.push(p);
  });
  groups.forEach(g => {
    if (g.name) box.append(el('h3','rule', g.name));
    const cards = el('div','cards');
    g.items.forEach(p => cards.append(printableCard(p)));
    box.append(cards);
  });
}

function printableCard(p){
  const c = el('div','card');
  c.append(el('i','spine'));
  const m = el('div','meta');
  m.append(el('h4', null, p.title));
  if (p.subtitle) m.append(el('p','topic-sub-line', p.subtitle));
  if (p.bytes) m.append(el('p', null, `PDF ${Math.round(p.bytes/1024)} KB`));
  c.append(m);
  const tools = el('div','guide-tools');
  const url = guideUrl('printables', p.pdf);
  tools.append(outLink(url, 'Print', 'go solid'));
  const sh = el('button','go','Share');
  sh.onclick = () => {
    if (canShare()) nativeShare({title: p.title, text: p.title + ' - free to print and share', url});
    else copyText(url, 'Link copied');
  };
  tools.append(sh);
  c.append(tools);
  return c;
}

/* ── Midrash study guides ─────────────────────────────────────────────────
   Published per book at handouts/<slug>/index.json, beside the interactive
   HTML and the PDF the handout was laid out as. Fetched rather than bundled:
   unlike a book pack these are not installed to the device, so the first
   visit needs a connection. The service worker keeps them once seen.

   The PDF is an anchor built through outLink, not a button - an installed
   home-screen app will not open a window for a script, but it will always
   follow a link. */
const GuideCache = {};
const guideSlug = pack => String(pack.id).toLowerCase();
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun',
                'Jul','Aug','Sep','Oct','Nov','Dec'];

function guideDate(iso){
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  return `${MONTHS[+m[2]-1]} ${+m[3]}, ${m[1]}`;
}

async function loadGuides(slug){
  if (slug in GuideCache) return GuideCache[slug];
  let data = null;
  try {
    const r = await fetch(`handouts/${slug}/index.json`, {cache:'no-store'});
    if (r.ok) data = await r.json();
  } catch (e) { data = null; }
  GuideCache[slug] = data;
  return data;
}

/* The book page shows one chip, and only once we know there are guides to
   open. A book with none looks exactly as it did before. */
async function fillGuideEntry(pack){
  const head = $('#guide-head'), box = $('#guide-chips');
  if (!head || !box) return;
  head.hidden = true; box.hidden = true; box.innerHTML = '';
  const slug = guideSlug(pack);
  const data = await loadGuides(slug);
  const list = (data && data.guides) || [];
  if (!list.length) return;
  if (!State.book || guideSlug(State.book) !== slug) return;
  const b = el('button', null,
    `${list.length} Midrash study ${list.length===1?'guide':'guides'}`);
  b.onclick = () => openGuides(slug, pack.title);
  box.append(b);
  head.hidden = false; box.hidden = false;
}

async function openGuides(slug, title){
  State.guideBook = {slug, title};
  go('guides');
  renderGuides(slug);
}

async function renderGuides(slug){
  const box = $('#guide-sections');
  if (!box) return;
  box.innerHTML = '';
  box.append(el('p','empty','Loading study guides...'));
  const data = await loadGuides(slug);
  const list = (data && data.guides) || [];
  box.innerHTML = '';
  if (!list.length){
    box.append(el('p','empty',
      'No study guides yet, or no connection to load the list.'));
    return;
  }
  const cards = el('div','cards');
  list.forEach(g => cards.append(guideCard(slug, g)));
  box.append(cards);
}

function guideCard(slug, g){
  const c = el('div','card');
  c.append(el('i','spine'));
  const m = el('div','meta');
  m.append(el('h4', null, g.title || g.chapters || 'Study guide'));
  if (g.chapters) m.append(el('p','topic-sub-line', g.chapters));
  const when = guideDate(g.date);
  if (when) m.append(el('p', null, when));
  c.append(m);

  const tools = el('div','guide-tools');
  if (g.html){
    const b = el('button','go solid','Read');
    b.onclick = () => openGuide(slug, g);
    tools.append(b);
  }
  if (g.pdf) tools.append(outLink(guideUrl(slug, g.pdf), 'PDF', 'go'));
  const sh = el('button','go','Share');
  sh.onclick = () => guideShareSheet(slug, g);
  tools.append(sh);
  c.append(tools);
  return c;
}

const guideUrl = (slug, file) =>
  new URL(`handouts/${slug}/${file}`, location.href).href;

/* Same two things are worth sending as a topic study: the guide itself, which
   opens in any browser, and the handout PDF, which is the thing you print and
   put in somebody's hand. The sheet offers both rather than guessing. */
function guideShareSheet(slug, g){
  const readUrl = g.html ? guideUrl(slug, g.html) : null;
  const pdfUrl  = g.pdf  ? guideUrl(slug, g.pdf)  : null;
  const title   = g.title || g.chapters || 'Study guide';
  sheet(title, body => {
    body.append(el('p','hint',
      'The link opens this study guide in any browser. The PDF is the one to print.'));

    const act = (label, cls, fn) => {
      const b = el('button', cls, label); b.onclick = fn; body.append(b);
    };

    const primary = readUrl || pdfUrl;
    if (canShare() && primary){
      act('Share this guide', 'primary', () => nativeShare({
        title,
        text: [title, g.chapters].filter(Boolean).join(' \u2014 '),
        url: primary,
      }));
    }
    if (readUrl){
      act('Copy the link', canShare() ? 'ghost' : 'primary',
          () => copyText(readUrl, 'Link copied'));
    }
    if (pdfUrl){
      const open = outLink(pdfUrl, 'Open the printable PDF', 'ghost');
      open.addEventListener('click', () => closeSheet());
      body.append(open);
      act('Copy the PDF link', 'ghost',
          () => copyText(pdfUrl, 'PDF link copied'));
    }
    if (primary) body.append(el('p','sharelink', primary));
  });
}

/* The guide keeps its own stylesheet inside a frame. Injecting it into the
   app would restyle the app: the export sets body, p, a, table and the root
   colour variables. */
function openGuide(slug, g){
  State.guide = g;
  const box = $('#guide-body');
  if (!box) return;
  box.innerHTML = '';
  const fr = document.createElement('iframe');
  fr.className = 'guide-frame';
  fr.title = g.title || 'Study guide';
  fr.src = `handouts/${slug}/${g.html}`;
  box.append(fr);
  go('guide');
}

/* ── connect with us ──────────────────────────────────────────────────────
   Facebook and YouTube both refuse to be framed by their normal page URLs, so
   the only way to keep somebody inside the app is each platform's own embed:
   the uploads player and the Page Plugin. Mail has no embed at all, so that
   panel copies the address and hands off to whatever mail app is installed.
   Nothing here loads until the panel is opened, so the front page makes no
   third-party requests. */
/* ── Ask a Question ───────────────────────────────────────────────────────
   One question goes to the ministry's own Ask service on kingdom-ai, through
   a Cloudflare tunnel. The answer always comes back with the passages it was
   written from, and every one is shown under it so each claim can be checked
   against the teaching itself. Nothing is stored on the device. */
const ASK_URL = 'https://ask.kingdom-life-ministry.com/ask';
const ASK_MAX = 300;

// Map a source file name back to a topic study in this build, if there is one
function askTopicId(file){
  if (!file) return null;
  const base = String(file).split('/').pop().replace(/\.pdf$/i, '');
  const tries = [base.replace(/-Handout$/i, ''), base.replace(/-Teaching-Handout$/i, ''), base]
    .map(s => s.toLowerCase());
  return tries.find(id => State.topics.some(t => t.id === id)) || null;
}

/* ── Kingdom Life subscription: sign-in and locked content ────────────────
   The members service on kingdom-ai signs people in with a 6-digit email
   code and says whether they subscribe. Paid text (the Apocrypha for now,
   later the audio and extra Ask questions) is only ever sent by that server,
   never kept in the public repos. The sign-in token stays on this device. */
const MEMBERS_URL = 'https://members.kingdom-life-ministry.com';
const Members = {
  get token(){ try { return localStorage.getItem('kl:member-token') || ''; } catch(e){ return ''; } },
  set token(v){ try { v ? localStorage.setItem('kl:member-token', v) : localStorage.removeItem('kl:member-token'); } catch(e){} },
  get email(){ try { return localStorage.getItem('kl:member-email') || ''; } catch(e){ return ''; } },
  set email(v){ try { v ? localStorage.setItem('kl:member-email', v) : localStorage.removeItem('kl:member-email'); } catch(e){} },
  member: null,                       // null until checked, then true or false
  async call(path, opts = {}){
    const headers = Object.assign({'Content-Type': 'application/json'}, opts.headers || {});
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    const r = await fetch(MEMBERS_URL + path, Object.assign({}, opts, {headers}));
    let d = {}; try { d = await r.json(); } catch(e){}
    if (r.status === 401 && this.token){ this.token = ''; this.member = null; }
    if (!r.ok){ const err = new Error(d.detail || 'The subscription server could not be reached.'); err.status = r.status; throw err; }
    return d;
  },
  async check(){
    if (!this.token){ this.member = false; return false; }
    try { const d = await this.call('/me'); this.member = !!d.member; this.email = d.email; }
    catch(e){ if (e.status === 401) this.member = false; }
    return !!this.member;
  },
  /* The Apocrypha audio plays in a normal audio player, which can't send the
     sign-in token, so subscribers get a pass that works for a few hours. */
  pass: null,
  async audioPass(){
    if (this.pass && this.pass.until > Date.now() + 1800000) return this.pass.pass;
    if (!this.token) throw new Error('Sign in to listen to the Apocrypha.');
    const d = await this.call('/apocrypha/audio-pass');
    this.pass = {pass: d.pass, until: d.expires * 1000};
    return d.pass;
  },
  async signOut(){ this.pass = null;  try { await this.call('/auth/logout', {method: 'POST'}); } catch(e){} this.token = ''; this.member = false; }
};

/* The sheet shown on anything locked. It signs people in, or tells a signed-in
   person who isn't subscribed how to become one. onUnlock runs once they are in. */
function memberSheet(what, onUnlock){
  sheet('Kingdom Life Subscription', body => {
    const say = (cls, msg) => body.append(el('p', cls, msg));
    const done = async () => { closeSheet(); if (onUnlock) onUnlock(); };
    if (Members.token && Members.member){ done(); return; }
    say('hint', (what ? what + ' is' : 'This is') + ' part of the Kingdom Life subscription, along with the audio Bible and extra Kingdom Ask questions.');
    if (Members.token){
      say('hint', 'You are signed in as ' + Members.email + ', but this email isn\'t subscribed yet.');
      const contact = el('button', 'primary', 'Ask about subscribing');
      contact.onclick = () => { location.href = 'mailto:michaelbenyah@kingdom-life-ministry.com?subject=' +
        encodeURIComponent('Kingdom Life subscription') + '&body=' + encodeURIComponent('My app email is ' + Members.email); };
      const recheck = el('button', 'go', 'I just subscribed, check again');
      recheck.onclick = async () => { if (await Members.check()) done(); else toast('Not switched on yet'); };
      const out = el('button', 'go', 'Sign out');
      out.onclick = async () => { await Members.signOut(); memberSheet(what, onUnlock); };
      const row = el('div', 'topic-tools'); row.append(recheck, out);
      body.append(contact, row);
      return;
    }
    say('hint', 'Already subscribed? Sign in with your email. We\'ll send you a 6-digit code, with no password to remember.');
    const f = el('div', 'field');
    const em = el('input'); em.type = 'email'; em.placeholder = 'Your email'; em.autocomplete = 'email'; em.value = Members.email;
    const code = el('input'); code.inputMode = 'numeric'; code.placeholder = '6-digit code'; code.maxLength = 6; code.autocomplete = 'one-time-code';
    code.hidden = true;
    f.append(em, code);
    const btn = el('button', 'primary', 'Email me a code');
    const msg = el('p', 'ask-msg');
    let sent = false;
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        if (!sent){
          const email = em.value.trim();
          if (!email){ toast('Type your email first'); return; }
          await Members.call('/auth/start', {method: 'POST', body: JSON.stringify({email})});
          sent = true; Members.email = email.toLowerCase();
          code.hidden = false; em.readOnly = true; code.focus();
          btn.textContent = 'Sign in';
          msg.textContent = 'Check your email (and the spam folder) for the code from Kingdom Life Ministry.';
        } else {
          const d = await Members.call('/auth/verify', {method: 'POST', body: JSON.stringify({email: Members.email, code: code.value})});
          Members.token = d.token; Members.email = d.email; Members.member = !!d.member;
          if (d.member){ toast('Signed in'); done(); }
          else memberSheet(what, onUnlock);
        }
      } catch(e){ msg.textContent = e.message; }
      finally { btn.disabled = false; }
    };
    body.append(f, btn, msg);
  });
}
window.KLMembers = Members;
window.KLMemberSheet = memberSheet;
window.KLWords = { passage: r => showPassage(r), words: r => refWordsSheet(r) };
window.KLApoc = { open: (b, c) => openApocChapter(b, c), wipe: () => apocWipe() };

function askSheet(){
  sheet('Ask a Question', body => {
    body.append(el('p', 'hint',
      'Ask about Scripture or the Kingdom Life teachings. Answers are written from the ' +
      'ministry\'s handouts and the World English Bible, with the sources shown underneath.'));
    const f = el('div', 'field');
    const ta = el('textarea');
    ta.maxLength = ASK_MAX;
    ta.placeholder = 'For example: Why do we keep the seventh day Sabbath?';
    ta.style.minHeight = '90px';
    const count = el('p', 'ask-count', `0 / ${ASK_MAX}`);
    ta.oninput = () => { count.textContent = `${ta.value.length} / ${ASK_MAX}`; };
    f.append(ta, count);
    const btn = el('button', 'primary', 'Ask');
    const out = el('div', 'ask-out');
    btn.onclick = () => runAsk(ta, btn, out);
    body.append(f, btn, out);
  });
}

async function runAsk(ta, btn, out){
  const q = ta.value.trim();
  if (!q){ toast('Type a question first'); return; }
  const say = msg => out.replaceChildren(el('p', 'ask-msg', msg));
  if (navigator.onLine === false){
    say('Ask needs an internet connection. Everything else in the app still works offline.');
    return;
  }
  btn.disabled = true; btn.textContent = 'Searching the teachings…';
  say('Searching the teachings and writing an answer. This can take up to a minute.');
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 150000);
    const r = await fetch(ASK_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({question: q}),
      signal: ctl.signal,
    });
    clearTimeout(timer);
    let d = {};
    try { d = await r.json(); } catch(e){ /* not JSON */ }
    if (!r.ok){ say(d.detail || 'Ask is not available right now. Please try again later.'); return; }
    renderAsk(out, d);
  } catch(e){
    say(e.name === 'AbortError'
      ? 'That took too long. Please try again in a minute.'
      : 'Could not reach Ask. Check your connection and try again.');
  } finally {
    btn.disabled = false; btn.textContent = 'Ask';
  }
}

function renderAsk(out, d){
  out.replaceChildren();
  out.append(el('div', 'ask-answer', String(d.answer || '')));
  if (d.disclaimer) out.append(el('p', 'ask-disclaimer', d.disclaimer));
  const src = Array.isArray(d.sources) ? d.sources : [];
  if (!src.length) return;
  out.append(el('h4', 'ask-src-head', 'Sources'));
  src.forEach(s => {
    const box = el('div', 'ask-src');
    box.append(el('p', 'ask-src-title', `[${s.n}] ${s.title}`));
    if (s.excerpt) box.append(el('p', 'ask-src-text', s.excerpt));
    const id = askTopicId(s.file);
    if (id){
      const b = el('button', 'ask-open', 'Open this study ›');
      b.onclick = () => { closeSheet(); openTopic(id); };
      box.append(b);
    }
    out.append(box);
  });
}

function connectSheet(){
  sheet('Connect with us', body => {
    body.append(el('p','hint',
      'YouTube and Facebook open inside the app. Email hands off to your mail app.'));
    const act = (label, cls, panel) => {
      const b = el('button', cls, label);
      b.onclick = () => { closeSheet(); openConnect(panel); };
      body.append(b);
    };
    act('Watch on YouTube',    'primary', 'youtube');
    act('Our Facebook pages',  'ghost',   'facebook');
    act('Email the ministry',  'ghost',   'email');
  });
}

function openConnect(panel){
  go('connect');
  showConnectPanel(panel || 'youtube');
}

const connectLoaded = {};
function showConnectPanel(which){
  $$('#connect-scope button').forEach(b =>
    b.classList.toggle('on', b.dataset.panel === which));
  ['youtube','facebook','email'].forEach(p => {
    const n = $('#connect-' + p);
    if (n) n.hidden = p !== which;
  });
  if (connectLoaded[which]) return;
  connectLoaded[which] = true;
  const box = $('#connect-' + which);
  if (!box) return;
  if (which === 'youtube')  fillYouTube(box);
  if (which === 'facebook') fillFacebook(box);
  if (which === 'email')    fillEmail(box);
}

function embedFrame(src, title){
  const f = el('iframe','embed');
  f.src = src;
  f.title = title;
  f.loading = 'lazy';
  f.referrerPolicy = 'strict-origin-when-cross-origin';
  f.setAttribute('allowfullscreen','');
  f.setAttribute('allow','encrypted-media; picture-in-picture; web-share');
  return f;
}

/* An anchor rather than a button: an installed home-screen app will not open a
   window for a script, but it will always follow a link. */
function outLink(url, label, cls){
  const a = el('a', cls || 'go', label);
  a.href = url; a.target = '_blank'; a.rel = 'noopener';
  const P = window.Capacitor && window.Capacitor.Plugins;
  if (P && P.Browser) a.onclick = e => { e.preventDefault(); openLink(url); };
  return a;
}

function fillYouTube(box){
  // "Latest" is the channel's uploads playlist (its id with UC swapped for UU),
  // followed by any playlists listed in MINISTRY.youtubePlaylists. Each player
  // is built the first time it is asked for, like the Facebook feeds.
  const lists = [];
  if (MINISTRY.channelId) lists.push(['Latest', 'UU' + MINISTRY.channelId.slice(2), true]);
  (MINISTRY.youtubePlaylists || []).forEach(([label, id]) => lists.push([label, id, false]));

  if (!lists.length){
    box.append(el('p','hint',
      'Every Midrash, and the teaching videos, live on the channel.'));
    const row = el('div','connect-tools');
    row.append(outLink(MINISTRY.youtube, 'Open the channel', 'go solid'));
    box.append(row);
    return;
  }

  const seg   = el('div','seg yt-seg');
  const stage = el('div','yt-stage');
  const built = {};

  const show = name => {
    $$('.yt-seg button', seg).forEach(b => b.classList.toggle('on', b.dataset.list === name));
    $$('.yt-feed', stage).forEach(n => { n.hidden = n.dataset.list !== name; });
    if (built[name]) return;
    built[name] = true;
    const [label, id, isUploads] = lists.find(([l]) => l === name);
    const feed = el('div','yt-feed');
    feed.dataset.list = name;
    feed.append(embedFrame(
      'https://www.youtube-nocookie.com/embed/videoseries?list=' + encodeURIComponent(id),
      label + ' \u00b7 Kingdom Life Ministry on YouTube'));
    const row = el('div','connect-tools');
    row.append(isUploads
      ? outLink(MINISTRY.youtube, 'Open the channel', 'go solid')
      : outLink('https://www.youtube.com/playlist?list=' + encodeURIComponent(id),
                'Open the playlist', 'go solid'));
    feed.append(row);
    stage.append(feed);
  };

  if (lists.length > 1){
    lists.forEach(([label], i) => {
      const b = el('button', i === 0 ? 'on' : null, label);
      b.dataset.list = label;
      b.onclick = () => show(label);
      seg.append(b);
    });
    box.append(seg);
  }
  box.append(stage);
  show(lists[0][0]);
  box.append(el('p','hint','Live every Saturday, 6:30 PM CT.'));
}

function fillFacebook(box){
  // Two pages, one panel. Each feed is built the first time it is asked for,
  // so opening Facebook does not pull down both of them.
  const seg   = el('div','seg fb-seg');
  const stage = el('div','fb-stage');
  const built = {};

  const show = name => {
    $$('.fb-seg button', seg).forEach(b => b.classList.toggle('on', b.dataset.page === name));
    $$('.fb-feed', stage).forEach(n => { n.hidden = n.dataset.page !== name; });
    if (built[name]) return;
    built[name] = true;
    const url  = MINISTRY.facebookPages.find(([label]) => label === name)[1];
    const feed = el('div','fb-feed');
    feed.dataset.page = name;
    feed.append(embedFrame(
      'https://www.facebook.com/plugins/page.php?href=' + encodeURIComponent(url) +
      '&tabs=timeline&small_header=false&adapt_container_width=true' +
      '&hide_cover=false&show_facepile=true',
      name + ' on Facebook'));
    const row = el('div','connect-tools');
    row.append(outLink(url, 'Open ' + name + '\u2019s page', 'go solid'));
    feed.append(row);
    stage.append(feed);
  };

  MINISTRY.facebookPages.forEach(([label], i) => {
    const b = el('button', i === 0 ? 'on' : null, label);
    b.dataset.page = label;
    b.onclick = () => show(label);
    seg.append(b);
  });

  box.append(seg, stage);
  show(MINISTRY.facebookPages[0][0]);
  box.append(el('p','hint',
    'The feeds above are Facebook\u2019s own panel, so they keep their styling.'));
}

function fillEmail(box){
  box.append(el('p','hint','Write to us any time. We read everything that comes in.'));
  const addr = el('p','connect-addr', MINISTRY.email);
  box.append(addr);
  const row = el('div','connect-tools');
  const copy = el('button','go solid','Copy address');
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(MINISTRY.email); toast('Address copied'); }
    catch(e){ toast('Could not copy \u2014 long press the address instead'); }
  };
  row.append(copy, outLink('mailto:' + MINISTRY.email, 'Open mail app'));
  box.append(row);
}

/* ── support ──────────────────────────────────────────────────────────── */
function supportSheet(){
  sheet('Support our ministry', body => {
    body.append(el('p','hint',
      'Everything given goes to outreach, the homeless care bags, and missions. ' +
      'No pressure at all. Prayer means just as much, and costs nothing.'));
    MINISTRY.support.forEach(([label, url]) => body.append(outLink(url, label, 'ghost')));
  });
}

/* ── the reader ───────────────────────────────────────────────────────── */
async function openTopic(id, opts={}){
  const t = State.topics.find(x => x.id === id);
  if (!t){ toast('That study is not in this build'); return; }

  State.topic = t; State.mode = 'topic'; State.tblocks = [];
  hideVerseBar();

  const box = $('#topic-body');
  box.innerHTML = '';
  box.append(el('p','kicker', t.day ? (t.series === 'armor' ? 'Armor of Elohim' : t.series === 'year' ? 'Through the Year' : 'Daily Devotional') : 'Topic Study'));
  box.append(el('h2','chapter', t.title));
  if (t.subtitle) box.append(el('p','topic-standfirst', t.subtitle));
  box.append(t.day ? devotionalTools(t) : topicTools(t));
  if (t.lede){
    const p = el('p','topic-lede');
    p.innerHTML = refHTML(t.lede);
    box.append(p);
  }

  t.sections.forEach((sec, si) => {
    const s = el('section','topic-part');
    if (sec.kicker)  s.append(el('p','part-kicker', sec.kicker));
    if (sec.collapsed){
      const d = document.createElement('details');
      d.className = 'topic-more';
      const sm = document.createElement('summary');
      sm.textContent = sec.heading || 'Read it all';
      d.append(sm);
      sec.blocks.forEach(b => d.append(topicBlock(t, si, b)));
      s.append(d);
    } else {
      if (sec.heading) s.append(el('h3','part-head', sec.heading));
      sec.blocks.forEach(b => s.append(topicBlock(t, si, b)));
    }
    box.append(s);
  });

  if (t.refIndex && t.refIndex.length) box.append(topicRefIndex(t));
  if (t.note) box.append(el('p','hint', t.note));
  box.append(t.day ? devotionalFooter(t) : topicFooter(t));

  LS.set('lastTopic', t.id);
  setHash('topic/' + t.id);
  if (!opts.quiet) go('topic');
}

function topicBlock(t, si, b){
  const i = State.tblocks.length;
  State.tblocks.push({k: b.k, si, block: b});

  let n;
  if (b.t === 'h'){
    n = el('h4','topic-head'); n.innerHTML = refHTML(b.v);
  } else if (b.t === 'q'){
    n = el('div','scripture');
    if (b.ref) n.append(refLine(b.ref));
    const p = el('p'); p.innerHTML = refHTML(b.v); n.append(p);
  } else if (b.t === 'c'){
    n = el('div','callout');
    if (b.title) n.append(el('p','callout-head', b.title));
    const p = el('p'); p.innerHTML = refHTML(b.v); n.append(p);
    if (b.ref) n.append(refLine(b.ref));
  } else if (b.t === 'l'){
    n = el('div','topic-points');
    const ul = el('ul');
    (b.items || []).forEach(x => { const li = el('li'); li.innerHTML = refHTML(x); ul.append(li); });
    n.append(ul);
    if (b.ref) n.append(refLine(b.ref));
  } else if (b.t === 'tbl'){
    n = el('div','tblwrap');
    const tb = el('table','tbl');
    (b.rows || []).forEach(r => {
      const tr = el('tr');
      const a = el('td'); a.innerHTML = refHTML(r.topic);
      const c = el('td'); c.innerHTML = refHTML(r.v);
      tr.append(a, c); tb.append(tr);
    });
    n.append(tb);
  } else {
    n = el('p', b.strong ? 'topic-lead' : null);
    n.innerHTML = refHTML(b.v);
  }

  n.classList.add('unit');
  n.dataset.i = i;
  const hl = State.marks.highlights[vkey(topicBookId(t.id), 0, b.k)];
  if (hl) n.dataset.hl = hl;
  if (State.marks.bookmarks.some(x => x.book === topicBookId(t.id) && x.verse === b.k))
    n.append(el('span','bm','❏'));

  // A reference inside a paragraph opens the passage; the paragraph around it
  // is still selectable, so the tap has to be told apart from the tap.
  n.onclick = e => { if (e.target.closest('a')) return; selectUnit(i, n); };
  return n;
}

function refLine(ref){
  const p = el('p','sref');
  p.append(refAnchor(ref));
  return p;
}

function topicRefIndex(t){
  const s = el('section','topic-part');
  s.append(el('p','part-kicker','Appendix'));
  s.append(el('h3','part-head','Every passage in this study'));
  const tb = el('table','tbl');
  t.refIndex.forEach(row => {
    const tr = el('tr');
    tr.append(el('td', null, row.topic));
    const td = el('td');
    let book = '';
    row.refs.forEach(ref => {
      // "Acts 13:14; 16:13" - the second one is still Acts, and a reader
      // tapping it should not be sent somewhere else.
      const m = ref.match(/^(.+?)\s+\d/);
      if (m) book = m[1];
      td.append(refAnchor(/^\d/.test(ref) && book ? `${book} ${ref}` : ref, ref));
    });
    tr.append(td); tb.append(tr);
  });
  const wrap = el('div','tblwrap'); wrap.append(tb); s.append(wrap);
  return s;
}

/* The PDF button is an anchor wearing a button's clothes. It has to be: an
   installed home-screen app will not open a window for a script, but it will
   always follow a link. */
function pdfLink(t, label){
  const a = el('a','go', label);
  a.href = t.pdfUrl;
  a.target = '_blank';
  a.rel = 'noopener';
  const P = window.Capacitor && window.Capacitor.Plugins;
  if (P && P.Browser)
    a.onclick = e => { e.preventDefault(); openLink(t.pdfUrl); };
  return a;
}

function topicFooter(t){
  const f = el('div','topic-footer');
  f.append(el('p','hint',
    'This study is also a printable handout. Share it, or open the PDF to print it.'));
  const row = el('div','topic-tools');
  const share = el('button','go solid','Share');
  share.onclick = () => shareSheet(t);
  row.append(share, pdfLink(t, 'Open the PDF'));
  f.append(row);
  return f;
}

function topicTools(t){
  const row = el('div','topic-tools');
  const share = el('button','go solid','Share');
  share.onclick = () => shareSheet(t);
  row.append(share, pdfLink(t, 'Handout PDF'));
  return row;
}

/* ── sharing ──────────────────────────────────────────────────────────────
   Two different things are worth sending: the study itself, which opens in the
   app or in any browser, and the handout, which is the thing you print and put
   in somebody's hand. The sheet offers both rather than guessing. */
function shareSheet(t){
  sheet(t.title, body => {
    body.append(el('p','hint',
      'The link opens this study in the app, or in a browser for anyone who has not installed it.'));

    const act = (label, cls, fn) => { const b = el('button', cls, label); b.onclick = fn; body.append(b); };

    if (canShare()){
      act('Share this study', 'primary', () => nativeShare({
        title: t.title,
        text: [t.title, t.subtitle].filter(Boolean).join(' — '),
        url: topicUrl(t),
      }));
    }
    act('Copy the link', canShare() ? 'ghost' : 'primary',
       () => copyText(topicUrl(t), 'Link copied'));
    const open = pdfLink(t, 'Open the printable PDF');
    open.className = 'ghost';
    open.addEventListener('click', () => closeSheet());
    body.append(open);
    act('Copy the PDF link', 'ghost', () => copyText(t.pdfUrl, 'PDF link copied'));

    body.append(el('p','sharelink', topicUrl(t)));
  });
}

function canShare(){
  const P = window.Capacitor && window.Capacitor.Plugins;
  return !!((P && P.Share) || navigator.share);
}

async function nativeShare(data){
  const P = window.Capacitor && window.Capacitor.Plugins;
  if (P && P.Share){
    try { await P.Share.share({title:data.title, text:data.text, url:data.url,
                               dialogTitle:'Share this study'}); closeSheet(); return; }
    catch(e){ /* the sheet was dismissed, or the plugin is not there */ }
  }
  if (navigator.share){
    try { await navigator.share(data); closeSheet(); return; }
    catch(e){ if (e && e.name === 'AbortError') return; }
  }
  copyText(data.url, 'Link copied');
}

function copyText(text, ok){
  if (!navigator.clipboard){ toast('Copy the link shown below'); return; }
  navigator.clipboard.writeText(text).then(() => { closeSheet(); toast(ok); },
                                           () => toast('Could not copy'));
}

/* ── scripture references inside the prose ────────────────────────────────
   The handouts cite in full - "Genesis 2:1-3", "1 Corinthians 15:20" - so the
   citations can be found in the text itself rather than tagged at build time.
   That means a reference is live wherever it appears: in a quotation's
   heading, in the middle of a sentence, and in the appendix. */
const BOOK_NAMES = [
  'Genesis','Exodus','Leviticus','Numbers','Deuteronomy','Joshua','Judges','Ruth',
  '1 Samuel','2 Samuel','1 Kings','2 Kings','1 Chronicles','2 Chronicles','Ezra',
  'Nehemiah','Esther','Job','Psalms','Psalm','Proverbs','Ecclesiastes',
  'Song of Solomon','Song of Songs','Isaiah','Jeremiah','Lamentations','Ezekiel',
  'Daniel','Hosea','Joel','Amos','Obadiah','Jonah','Micah','Nahum','Habakkuk',
  'Zephaniah','Haggai','Zechariah','Malachi',
  'Matthew','Mark','Luke','John','Acts','Romans','1 Corinthians','2 Corinthians',
  'Galatians','Ephesians','Philippians','Colossians','1 Thessalonians',
  '2 Thessalonians','1 Timothy','2 Timothy','Titus','Philemon','Hebrews','James',
  '1 Peter','2 Peter','1 John','2 John','3 John','Jude','Revelation',
];
const REF_RX = new RegExp(
  '\\b(' + BOOK_NAMES.slice().sort((a,b)=>b.length-a.length)
                     .map(n => n.replace(/ /g,'\\s+')).join('|') + ')' +
  '\\s+(\\d{1,3})(?::(\\d{1,3}(?:\\s*[-–]\\s*\\d{1,3})?' +
  '(?:\\s*,\\s*\\d{1,3}(?:\\s*[-–]\\s*\\d{1,3})?)*))?', 'g');

/** A hotline number and a bare domain are the two things in a handout a
    reader needs to act on, so they are made tappable alongside the citations.
    Both run on already-escaped text, and the phone pattern is deliberately
    narrow so a verse range or a year is never turned into a dial link. */
const TEL_RX  = /\b1-\d{3}-\d{3}-\d{4}\b/g;
const SITE_RX = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|org|net|info|gov)(?:\/[^\s<>"]*[^\s<>".,;:!?)])?/gi;

function linkHTML(html){
  return html
    .replace(TEL_RX, m => `<a href="tel:${m.replace(/-/g, '')}" class="extlink">${m}</a>`)
    // The reader is already in the app, so a link to it is a link to here.
    .replace(SITE_RX, m => /(^|\.)kingdom-life-ministry\.com/i.test(m) ? m
      : `<a href="https://${m}" class="extlink" target="_blank" rel="noopener noreferrer">${m}</a>`);
}

/** Escaped HTML with every scripture citation turned into a tappable link. */
function refHTML(s){
  return linkHTML(esc(s).replace(REF_RX, m => `<a href="#" class="reflink inline" data-ref="${m}">${m}</a>`));
}

/** A standalone reference, shown as `label` and opening `ref`. */
function refAnchor(ref, label){
  const a = el('a','reflink', label || ref);
  a.href = '#';
  a.dataset.ref = ref;
  return a;
}

/** Which installed book, if any, holds this passage. */
async function packForBook(name){
  const want = String(name || '').trim().toLowerCase();
  const entry = libraryEntries().find(p => String(p.title||'').toLowerCase() === want);
  if (!entry || !State.installed.includes(entry.id)) return null;
  return await loadPack(entry.id);
}

function verseNums(spec){
  const out = [];
  String(spec || '').split(',').forEach(part => {
    const m = part.trim().match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (m){ for (let v = +m[1]; v <= +m[2] && out.length < 40; v++) out.push(v); }
    else if (/^\d+$/.test(part.trim())) out.push(+part.trim());
  });
  return out;
}

/* A reference opens here whether or not the book behind it is installed. If it
   is, the passage is read out of the reader's own copy and they can jump
   straight to it; if it is not, they are told so plainly and handed the
   passage on the web instead. */
async function showPassage(ref){
  const m = String(ref).match(/^(.+?)\s+(\d{1,3})(?::(.+))?$/);
  const pack = m ? await packForBook(m[1]) : null;
  const chNum = m ? +m[2] : 0;
  const nums = m ? verseNums(m[3]) : [];
  const ch = pack ? pack.chapters.find(c => c.num === chNum) : null;

  let text = '';
  if (ch){
    const want = nums.length ? nums : [];
    if (want.length){
      text = want.map(v => ch.verses[String(v)] ? `${sup(v)} ${ch.verses[String(v)]}` : '')
                 .filter(Boolean).join(' ');
    }
  }
  // No installed book covers it, so try the scripture text.
  let fromScripture = false;
  if (!text && m){
    text = await scriptureText(m[1], +m[2], nums);
    fromScripture = !!text;
  }

  sheet(ref, body => {
    if (text){
      body.append(el('p','vtext', text));
      if (fromScripture) body.append(el('p','hint','World English Bible'));
    }
    else if (ch) body.append(el('p','vtext', `${pack.title} ${chNum} is installed on this device.`));
    else if (!scriptureInstalled()) body.append(el('p','hint',
      'Install the World English Bible from Bible Study and passages like this one ' +
      'open right here instead of on the web.'));
    else body.append(el('p','hint', m
      ? `${m[1]} could not be found in the scripture text, so the passage opens on the web.`
      : 'That reference could not be read.'));

    const row = el('div','row');
    const inWeb = m && scriptureCache && canonBook(m[1], scriptureCache.books);
    if (inWeb && scriptureCache.books[inWeb][String(chNum)]){
      const w = el('button','ghost','Hebrew & Greek words');
      w.onclick = () => refWordsSheet(ref);
      row.append(w);
    }
    if (inWeb && scriptureCache.books[inWeb][String(chNum)]){
      const r = el('button','ghost','Read in the Bible');
      r.onclick = () => { closeSheet(); openBibleChapter(inWeb, chNum, {verse: nums[0] || null}); };
      row.append(r);
    }
    if (ch){
      const b = el('button','ghost','Go to the passage');
      b.onclick = () => {
        closeSheet();
        State.mode = 'book';
        openBook(pack.id, true).then(() => openChapter(chNum, nums[0] || null));
      };
      row.append(b);
    }
    const a = link('Open in BibleGateway',
      'https://www.biblegateway.com/passage/?search=' + encodeURIComponent(ref) + '&version=WEB',
      'ghost');
    a.style.textAlign = 'center'; a.style.textDecoration = 'none';
    row.append(a);
    body.append(row);
  });
}

/* ── selecting a paragraph ────────────────────────────────────────────────
   The same bar the reader already knows from the books, doing the same five
   things, on a paragraph instead of a verse. */
function selectUnit(i, node){
  const at = State.selected.indexOf(i);
  if (at >= 0){ State.selected.splice(at, 1); node.classList.remove('sel'); }
  else { State.selected.push(i); State.selected.sort((a,b)=>a-b); node.classList.add('sel'); }
  if (!State.selected.length){ hideVerseBar(); return; }
  showVerseBar();
}

const topicUnit = i => State.tblocks[i];
const topicKey  = i => vkey(topicBookId(State.topic.id), 0, topicUnit(i).k);

function topicSelectionLabel(){
  const t = State.topic, vs = State.selected;
  if (!vs.length) return t.title;
  const sec = t.sections[topicUnit(vs[0]).si] || {};
  const part = sec.heading || sec.kicker || '';
  return part ? `${t.title} · ${part}` : t.title;
}

const topicSelectionText = () =>
  State.selected.map(i => blockText(topicUnit(i).block)).join('\n\n');

function topicAction(act){
  const t = State.topic, vs = State.selected;
  if (!vs.length) return;
  const first = vs[0];
  const ref = topicSelectionLabel();

  if (act === 'bookmark'){
    const key = topicUnit(first).k;
    const at = State.marks.bookmarks.findIndex(
      b => b.book === topicBookId(t.id) && b.verse === key);
    if (at >= 0){ State.marks.bookmarks.splice(at, 1); toast('Bookmark removed'); }
    else {
      State.marks.bookmarks.unshift({book: topicBookId(t.id), bookTitle: t.title,
        chapter: 0, verse: key, ref, note: '', at: Date.now()});
      toast('Bookmarked');
    }
    saveMarks(); reopenTopic(key);
  }
  else if (act === 'note') topicNoteSheet(first, ref);
  else if (act === 'copy'){
    copyText(`${topicSelectionText()}\n\n${t.title} — ${topicUrl(t)}`,
             vs.length > 1 ? `Copied ${vs.length} paragraphs` : 'Copied');
  }
  else if (act === 'words'){
    const refs = topicRefs();
    if (refs.length) pickRefWords(refs);
    else toast('Select a paragraph with a scripture reference');
  }
  else if (act === 'clear'){ setHighlight(null); hideVerseBar(); toast('Cleared'); }
}

function topicNoteSheet(i, ref){
  const t = State.topic, key = topicUnit(i).k;
  const existing = State.marks.bookmarks.find(
    b => b.book === topicBookId(t.id) && b.verse === key);
  sheet(ref, body => {
    const f = el('div','field');
    f.append(el('label', null, 'Your note'));
    const ta = el('textarea');
    ta.value = existing ? existing.note : '';
    ta.placeholder = 'What did you see here?';
    f.append(ta); body.append(f);
    const b = el('button','primary','Save note');
    b.onclick = () => {
      let bm = existing;
      if (!bm){
        bm = {book: topicBookId(t.id), bookTitle: t.title, chapter: 0, verse: key,
              ref, note: '', at: Date.now()};
        State.marks.bookmarks.unshift(bm);
      }
      bm.note = ta.value.trim(); bm.at = Date.now(); bm.ref = ref;
      saveMarks(); closeSheet(); reopenTopic(key); toast('Saved');
    };
    body.append(b);
  });
}

/** Redraw the open study and come back to the paragraph that was being worked
    on, so a bookmark's mark appears without losing the reader's place. */
async function reopenTopic(key){
  const y = window.scrollY;
  await openTopic(State.topic.id, {quiet:true});
  window.scrollTo(0, y);
  if (key) flashBlock(key);
}

function flashBlock(key){
  const i = State.tblocks.findIndex(x => x.k === key);
  if (i < 0) return;
  const n = $(`.unit[data-i="${i}"]`);
  if (!n) return;
  n.classList.add('found');
  setTimeout(() => n.classList.remove('found'), 1400);
}

async function openTopicAt(bookId, key){
  const t = topicOf(bookId);
  if (!t) { toast('That study is not in this build'); return; }
  await openTopic(t.id);
  const i = State.tblocks.findIndex(x => x.k === key);
  if (i >= 0) setTimeout(() => {
    const n = $(`.unit[data-i="${i}"]`);
    if (n) n.scrollIntoView({block:'center'});
    flashBlock(key);
  }, 60);
}

/* ── deep links ───────────────────────────────────────────────────────────
   A shared link is #topic/<id>, which GitHub Pages, the installed web app and
   the APK all hand straight to the page rather than to a server. */
function readHash(){
  const m = String(location.hash || '').match(/^#topic\/([a-z0-9-]+)/i);
  return m ? m[1] : null;
}
function setHash(h){
  try { history.replaceState(null, '', '#' + h); } catch(e){ /* file:// and the APK */ }
}
function clearHash(){
  if (location.hash) { try { history.replaceState(null, '', location.pathname + location.search); } catch(e){} }
}

/* ── read the Bible straight through, with audio ──────────────────────────
   The scripture text installed above was only ever read a verse at a time,
   through passage popups and search. This lets it be read like a Bible: pick
   a book, pick a chapter, read, and step to the next chapter. All of it comes
   out of IndexedDB, so it works on a plane.

   Audio is one MP3 per chapter on a server of ours (each voice's base), laid out as
   <base>/<book-slug>/<chapter>.mp3 with an index.json listing what is there.
   A chapter streams when there is signal. A whole book can be saved to the
   device for offline listening; those files live in their own IndexedDB
   database so they never crowd the book packs. Moving the audio to another
   host is a change to a voice's base and nothing else.

   There is more than one recording ("voice"), and the listener picks one.
   David Williams was the first, so his index, saved-book list and saved
   chapters keep their original unprefixed names; other voices add their id. */
const AUDIO_HOST = 'https://audio.kingdom-life-ministry.com';
const VOICES = [
  { id:'kingdom',  name:'Kingdom Life voice', base: AUDIO_HOST + '/kingdom',
    about:'Reads the text on your screen, with YHWH and Yahshua. A computer voice.' },
  { id:'williams', name:'David Williams', base: AUDIO_HOST + '/web',
    about:'A human narrator (public domain). He reads the traditional WEB, so you will hear “LORD” and “Jesus.”' },
];
/* The Septuagint and the Apocrypha have one reading each, in the Kingdom Life
   voice. The Septuagint sits with the other public audio. The Apocrypha comes
   from the members server, which only plays it with a pass (Members.audioPass). */
const LXX_VOICE  = { id:'lxx',  name:'Kingdom Life voice', base: AUDIO_HOST + '/lxx', of:'Septuagint (LXX2012)' };
const APOC_VOICE = { id:'apoc', name:'Kingdom Life voice', base: 'https://members.kingdom-life-ministry.com/apocrypha/audio',
                     of:'Apocrypha (LXX2012)', members: true };
/* The reading that goes with the text the reader is showing for this book. */
const voiceFor = book => APOC_NAMES.has(book) ? APOC_VOICE
  : bibleText === 'lxx' && lxxHas(book) ? LXX_VOICE : audioVoice;
const voiceById = id => VOICES.find(v => v.id === id) || VOICES[0];
let audioVoice = voiceById(LS.get('audioVoice', VOICES[0].id));
const voiceKey = (name, v = audioVoice) => v.id === 'williams' ? name : `${name}.${v.id}`;
const chapterKey = (slug, ch, v = audioVoice) =>
  v.id === 'williams' ? `${slug}/${ch}` : `${v.id}:${slug}/${ch}`;

const Bible = {
  book: null, chapter: null,
  index: LS.get(voiceKey('audioIndex'), null),   // last good copy of <base>/index.json
  saved: LS.get(voiceKey('audioSaved'), {}),     // book -> true when every chapter is on the device
  busy: {},                                      // voice:book -> true while a download runs
};
/* Bible.index and Bible.saved belong to the chosen WEB voice; the Septuagint
   and Apocrypha readings keep their own. */
const otherIndex = {}, otherSaved = {};
const indexOf = v => v === audioVoice ? Bible.index
  : (otherIndex[v.id] !== undefined ? otherIndex[v.id] : (otherIndex[v.id] = LS.get(voiceKey('audioIndex', v), null)));
const savedOf = v => v === audioVoice ? Bible.saved
  : (otherSaved[v.id] || (otherSaved[v.id] = LS.get(voiceKey('audioSaved', v), {})));

/* ── the names on screen ──────────────────────────────────────────────────
   The installed text has the restored names. "Traditional" shows the names
   the David Williams reading uses, so people can read along with him:
   YHWH -> "the LORD" the way the LORD editions of the WEB read it ("Lord
   YHWH" -> "Lord GOD", and no "the" when YHWH is spoken to: "LORD, hear
   me"), Yahshua -> Jesus, Messiah -> Christ. In John 1:41 and 4:25 the WEB
   itself has "Messiah" first (the word being explained), so that one stays.
   "Yah" is left as it is. The added "the" shifts word positions, so the
   Hebrew/Greek word study always reads the installed (restored) text. */
const TEXT_EDITIONS = [
  { id:'restored',    name:'Restored names',    about:'YHWH and Yahshua, as the app has always shown.' },
  { id:'traditional', name:'Traditional names', about:'LORD and Jesus Christ, to read along with David Williams.' },
];
let textEdition = LS.get('textEdition', 'restored');
function setTextEdition(id){ textEdition = id; LS.set('textEdition', id); }
function shownText(book, c, v, t){
  if (textEdition !== 'traditional' || !t) return t;
  const keepFirst = book === 'John' && ((+c === 1 && +v === 41) || (+c === 4 && +v === 25));
  let i = 0;
  return t.replace(/\bLord YHWH\b/g, 'Lord GOD')
          .replace(/\bYHWH\b/g, (m, at, str) => {
            const pre = str.slice(0, at), post = str.slice(at + 4);
            const prev = (pre.match(/([A-Za-z]+)\W*$/) || [])[1] || '';
            if (/^(the|o)$/i.test(prev)) return 'LORD';
            const start = /(^|[.!?;:]\s+|[“‘"(]\s*)$/.test(pre);
            const spokenTo = (start && /^,/.test(post) && !/^, the\b/.test(post))
                          || (/,\s*$/.test(pre) && /^[!?,]/.test(post));
            if (spokenTo) return 'LORD';
            return start ? 'The LORD' : 'the LORD';
          })
          .replace(/\bYahshua\b/g, 'Jesus')
          .replace(/\bMessiah\b/g, m => (keepFirst && i++ === 0) ? m : 'Christ');
}

function setVoice(id){
  audioVoice = voiceById(id);
  LS.set('audioVoice', audioVoice.id);
  Bible.index = LS.get(voiceKey('audioIndex'), null);
  Bible.saved = LS.get(voiceKey('audioSaved'), {});
  loadAudioIndex().then(() => { paintAudioBadges(); paintPlayer(); });
}

const bookSlug = name => String(name).toLowerCase().replace(/\s+/g, '-');
const BIBLE_PREFIX = 'bible-';
const isBibleId = id => String(id).startsWith(BIBLE_PREFIX);
const bibleId   = book => BIBLE_PREFIX + bookSlug(book);
const LXX_PREFIX = BIBLE_PREFIX + 'lxx-';
const isLxxId    = id => String(id).startsWith(LXX_PREFIX);
const lxxBibleId = book => LXX_PREFIX + bookSlug(book);
const APOC_PREFIX = BIBLE_PREFIX + 'apoc-';
const isApocId    = id => String(id).startsWith(APOC_PREFIX);
const apocBibleId = book => APOC_PREFIX + bookSlug(book);
function bibleBookOf(id){
  if (isApocId(id)){
    const slug = String(id).slice(APOC_PREFIX.length);
    return (APOC_BOOKS.find(([b]) => bookSlug(b) === slug) || [null])[0];
  }
  const lxx = isLxxId(id);
  const src = lxx ? lxxCache : scriptureCache;
  if (!src) return null;
  const slug = String(id).slice((lxx ? LXX_PREFIX : BIBLE_PREFIX).length);
  return Object.keys(src.books).find(b => bookSlug(b) === slug) || null;
}
/* The verses of a chapter in whichever text the reader is showing. */
function bibleChapterText(book, c, lxx = Bible.apoc ? 'apoc' : Bible.lxx){
  if (lxx === 'apoc') return (apocCache[book] && apocCache[book][String(c)]) || null;
  const src = lxx ? lxxCache : scriptureCache;
  return (src && src.books[book] && src.books[book][String(c)]) || null;
}

/* ── word tags for the whole Bible ────────────────────────────────────────
   One small file per book (packs/tags/<book>.json, built by
   pipeline/build_bible_tags.py) says which English word stands for which
   Hebrew or Greek word. Only the book being read is fetched; the service
   worker keeps it for offline. */
const BibleTags = {};
async function bibleTags(book){
  if (BibleTags[book]) return BibleTags[book];
  try {
    const r = await fetch(`packs/tags/${bookSlug(book)}.json`);
    if (!r.ok) return null;
    const d = await r.json();
    BibleTags[book] = d.tags || {};
  } catch(e){ return null; }
  return BibleTags[book];
}
async function bibleTagsFor(book, ch, v){
  const t = await bibleTags(book);
  return t ? (t[`${ch}:${v}`] || []) : null;
}

/* Every verse where a Strong's number stands, in one book or the whole Bible.
   The whole Bible means fetching all 66 tag files (3.6 MB) the first time;
   after that they come from the device. */
async function wordUsesSheet(num, books){
  const s = await loadScripture(); if (!s) return;
  const list = books || Object.keys(s.books);
  const lex = await loadLex();
  const e = lex.entries[num] || {};
  sheet(`${num} ${e.translit || ''}`.trim(), async body => {
    const status = el('p','hint', 'Looking…');
    const box = el('div');
    body.append(status, box);
    const hits = [];
    for (let i = 0; i < list.length; i++){
      if (!books) status.textContent = `Looking through ${list[i]}… (${i+1} of ${list.length})`;
      const tags = await bibleTags(list[i]);
      if (!tags) continue;
      for (const key in tags){
        const idx = tags[key].filter(t => t[1] === num).map(t => t[0]);
        if (!idx.length) continue;
        const [c, v] = key.split(':');
        hits.push({book: list[i], c: +c, v: +v, idx});
      }
    }
    hits.sort((a, b) => list.indexOf(a.book) - list.indexOf(b.book) || a.c - b.c || a.v - b.v);
    const where = books ? books[0] : 'the Bible';
    status.textContent = hits.length
      ? `${hits.length} verse${hits.length === 1 ? '' : 's'} in ${where}` + (hits.length > 300 ? ', first 300 shown' : '')
      : `Not found in ${where}.`;
    hits.slice(0, 300).forEach(h => {
      const text = (s.books[h.book][String(h.c)] || {})[String(h.v)] || '';
      const row = el('div','res');
      row.append(el('p','ref', `${h.book} ${h.c}:${h.v}`));
      const p = el('p');
      text.split(/(\s+)/).reduce((wi, tok) => {
        if (/^\s+$/.test(tok)){ p.append(document.createTextNode(tok)); return wi; }
        if (h.idx.includes(wi + 1)){ const b = el('b', null, tok); b.style.background = 'var(--band)'; p.append(b); }
        else p.append(document.createTextNode(tok));
        return wi + 1;
      }, -1);
      row.append(p);
      row.onclick = () => { closeSheet(); openBibleChapter(h.book, h.c, {verse: h.v}); };
      box.append(row);
    });
  });
}

const AudioDB = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('kls-audio', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('ch');
    r.onsuccess = () => res(r.result);
    r.onerror   = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('ch', mode), s = t.objectStore('ch');
      const q = fn(s);
      t.oncomplete = () => res(q && q.result);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    get: k      => tx('readonly',  s => s.get(k)),
    put: (k, v) => tx('readwrite', s => s.put(v, k)),
    del: k      => tx('readwrite', s => s.delete(k)),
  };
})();

async function loadAudioIndex(v = audioVoice){
  try {
    const r = await fetch(v.base + '/index.json', {cache:'no-store'});
    if (!r.ok) return indexOf(v);
    const d = await r.json();
    if (d && d.books){
      LS.set(voiceKey('audioIndex', v), d);
      if (v === audioVoice) Bible.index = d;
      else if (v === LXX_VOICE || v === APOC_VOICE) otherIndex[v.id] = d;
    }
  } catch(e){ /* offline: keep the last good copy */ }
  return indexOf(v);
}

/* true / false when the index says, null when there is no index yet */
function hasAudio(book, v = voiceFor(book)){
  const i = indexOf(v);
  if (!i || !i.books) return null;
  return !!i.books[book];
}

async function bibleBooks(){
  const s = await loadScripture();
  if (!s) return null;
  return Object.keys(s.books).map(name =>
    ({ name, chapters: Object.keys(s.books[name]).length }));
}

/* ── book list ── */
async function renderBible(){
  const box = $('#bible-body');
  const turn = renderBible.turn = (renderBible.turn || 0) + 1;
  const books = await bibleBooks();
  if (bibleText === 'lxx' && lxxInstalled()) await loadLxx();
  if (turn !== renderBible.turn) return;        // a newer draw is on its way
  box.innerHTML = '';
  if (!books){
    box.append(el('p','lede',
      'The Bible reads from the World English Bible text stored on your device. ' +
      'Install it once and every book reads with no signal.'));
    const c = el('div','card');
    c.append(el('i','spine'));
    const m = el('div','meta');
    m.append(el('h4', null, SCRIPTURE.title));
    m.append(el('p', null, `66 books · ${(SCRIPTURE.bytes/1048576).toFixed(1)} MB download`));
    c.append(m);
    const b = el('button','go solid','Install');
    b.onclick = async () => { await installScripture(b); renderBible(); };
    c.append(b);
    box.append(c);
    return;
  }
  const badges = () => { if (State.view === 'bible') paintAudioBadges(); };
  loadAudioIndex().then(badges);
  if (bibleText === 'lxx') loadAudioIndex(LXX_VOICE).then(badges);
  if (Members.token) loadAudioIndex(APOC_VOICE).then(badges);

  const last = LS.get('bibleLast', null);
  if (last && books.some(b => b.name === last.book)){
    const r = el('button','wide-btn bible-resume', `Continue reading ${last.book} ${last.chapter}`);
    r.onclick = () => openBibleChapter(last.book, last.chapter);
    box.append(r);
  }
  const part = (title, list) => {
    box.append(el('h3','rule', title));
    const g = el('div','bible-books');
    list.forEach(b => {
      const btn = el('button', null);
      btn.dataset.book = b.name;
      btn.append(el('span', 'bb-name', b.name));
      btn.append(el('span', 'bb-ch', b.chapters === 1 ? '1 chapter' : `${b.chapters} chapters`));
      btn.onclick = () => bibleChapterSheet(b.name);
      g.append(btn);
    });
    box.append(g);
  };
  part('Old Testament', books.slice(0, 39));
  part('New Testament', books.slice(39));
  apocPart(box);
  box.append(el('p','hint',
    'Books marked ♪ have audio. Audio streams when you have signal, or save a book ' +
    'to your device from its chapter list to listen offline.'));
  paintAudioBadges();
}

function paintAudioBadges(){
  $$('#bible-body .bible-books button').forEach(b => {
    const name = b.dataset.book;
    b.classList.toggle('has-audio', hasAudio(name) === true);
    b.classList.toggle('saved', !!savedOf(voiceFor(name))[name]);
  });
}

async function bibleChapterSheet(book){
  const books = await bibleBooks(); if (!books) return;
  const info = books.find(b => b.name === book); if (!info) return;
  if (bibleText === 'lxx' && lxxInstalled()) await loadLxx();
  if (voiceFor(book) === LXX_VOICE) info.chapters = Object.keys(lxxCache.books[book]).length;
  if (info.chapters === 1) return openBibleChapter(book, 1);
  sheet(book, body => {
    const g = el('div','grid');
    for (let c = 1; c <= info.chapters; c++){
      const b = el('button', null, String(c));
      if (Bible.book === book && Bible.chapter === c) b.classList.add('here');
      else if (readMarker('bible-' + bookSlug(book), c)) b.classList.add('read');
      b.onclick = () => { closeSheet(); openBibleChapter(book, c); };
      g.append(b);
    }
    body.append(g);
    if (hasAudio(book) !== false) body.append(audioSaveRow(book, info.chapters));
  });
}

/* ── one chapter ── */
async function openBibleChapter(book, chNum, opts={}){
  if (APOC_NAMES.has(book)) return openApocChapter(book, chNum, opts);
  const s = await loadScripture(); if (!s) return go('bible');
  if (opts.text) setBibleText(opts.text);
  if (lxxInstalled()) await loadLxx();
  const books = Object.keys(s.books);
  const isOT = books.indexOf(book) < 39;
  const lxx = bibleText === 'lxx' && isOT && lxxHas(book);
  const src = lxx ? lxxCache : s;
  if (!src.books[book]) return;
  // switching texts can leave a chapter number the other text does not have
  chNum = Math.min(chNum, Object.keys(src.books[book]).length);
  const ch = src.books[book][String(chNum)];
  if (!ch) return;
  const total = Object.keys(src.books[book]).length;
  const countIn = b => Object.keys((bibleText === 'lxx' && lxxHas(b) ? lxxCache : s).books[b]).length;
  Bible.book = book; Bible.chapter = chNum; Bible.lxx = lxx; Bible.apoc = false;
  State.mode = 'bible'; hideVerseBar();
  LS.set('bibleLast', {book, chapter: chNum});
  markSeen('bible-' + bookSlug(book), chNum);
  bibleTags(book);                       // fetch the word list while they read

  const box = $('#bibleread-body'); box.innerHTML = '';
  box.append(el('p','kicker', lxx ? LXX.title : SCRIPTURE.title));
  box.append(el('h2','chapter', lxx && book === 'Psalms' && hebrewPsalm(chNum) !== String(chNum)
    ? `Psalm ${chNum} (Hebrew ${hebrewPsalm(chNum)})` : `${book} ${chNum}`));
  if (isOT) box.append(textRow(book, chNum));
  if (lxx) box.append(el('p','hint lxx-note', LXX.note +
    (book === 'Psalms' ? ' Psalms use the Greek numbers; the Hebrew number is shown beside them.' : '')));
  else if (isOT && bibleText === 'lxx' && lxxCache)
    box.append(el('p','hint lxx-note', `The Septuagint download has no ${book}, so this is the World English Bible.`));
  box.append(playerBar());
  if (!lxx) box.append(voiceRow());
  else if (!indexOf(LXX_VOICE)) loadAudioIndex(LXX_VOICE).then(paintPlayer);

  const tools = el('div','bible-tools');
  const find = el('button','ghost','🔍 Search the Bible');
  find.onclick = scriptureSearchSheet;
  const mine = el('button','ghost','❏ My marks');
  mine.onclick = () => { renderMarks(); go('marks'); };
  tools.append(find, mine);
  box.append(tools);
  box.append(el('p','hint bible-tip','Tap a verse to highlight, note, bookmark, copy, or see its Hebrew and Greek words.'));

  const id = lxx ? lxxBibleId(book) : bibleId(book);
  Object.keys(ch).map(Number).sort((a,b) => a-b).forEach(v => {
    const d = el('div','verse');
    d.dataset.v = v;
    const hl = State.marks.highlights[vkey(id, chNum, v)];
    if (hl) d.dataset.hl = hl;
    d.append(el('span','vn', String(v)));
    d.append(document.createTextNode(shownText(book, chNum, v, ch[String(v)])));
    const bm = State.marks.bookmarks.find(b => b.book===id && b.chapter===chNum && b.verse===v);
    if (bm){
      const m = el('span','bm', bm.note ? '✎' : '❏');
      m.title = bm.note ? 'Your note' : 'Bookmarked';
      if (bm.note) m.onclick = e => { e.stopPropagation(); noteSheet(v, bm.ref || `${book} ${chNum}:${v}`); };
      d.append(m);
    }
    d.onclick = () => selectVerse(v, d);
    box.append(d);
  });

  const prev = chNum > 1 ? [book, chNum-1]
    : (books.indexOf(book) > 0 ? (b => [b, countIn(b)])(books[books.indexOf(book)-1]) : null);
  const next = chNum < total ? [book, chNum+1]
    : (books.indexOf(book) < books.length-1 ? [books[books.indexOf(book)+1], 1] : null);
  Bible.prev = prev; Bible.next = next;

  const nav = el('div','bible-nav');
  const pb = el('button','ghost', prev ? `‹ ${prev[0]} ${prev[1]}` : '');
  pb.disabled = !prev; pb.onclick = () => prev && openBibleChapter(prev[0], prev[1]);
  const nb = el('button','ghost', next ? `${next[0]} ${next[1]} ›` : '');
  nb.disabled = !next; nb.onclick = () => next && openBibleChapter(next[0], next[1]);
  nav.append(pb, nb);
  box.append(nav);
  if (hasAudio(book) !== false) box.append(audioSaveRow(book, total));

  $('#prev-ch').disabled = !prev;
  $('#next-ch').disabled = !next;
  $('#prev-num').textContent = prev ? prev[1] : '';
  $('#next-num').textContent = next ? next[1] : '';

  const y = window.scrollY;
  go('bibleread', {replace: State.view === 'bibleread', keepScroll: opts.keepScroll});
  if (opts.keepScroll) window.scrollTo(0, y);
  else if (opts.verse){
    const n = box.querySelector(`.verse[data-v="${opts.verse}"]`);
    if (n) setTimeout(() => { n.scrollIntoView({block:'center'}); n.classList.add('found'); }, 60);
  }

  // if a chapter was playing, keep listening on the one just opened
  if (opts.play || Player.playing()) playChapter(book, chNum);
  else paintPlayer();
}

/* ── the Apocrypha (Kingdom Life subscription) ────────────────────────────
   LXX2012, public domain. The text is never in the public repos: the members
   server sends a book only to a signed-in subscriber, and the app keeps it on
   the device so it reads offline. If the subscription ends, the next check
   online removes the stored books. Marks use their own ids (bible-apoc-...). */
const APOC_TITLE = 'Apocrypha (LXX2012)';
const APOC_NOTE = 'LXX2012, public domain. The Greek has Kyrios (Lord); Kingdom Life Ministry shows YHWH ' +
  'where Lord refers to the Most High. The Greek itself does not contain the name.';
const APOC_BOOKS = [['Tobit',14],['Judith',16],['Wisdom of Solomon',19],['Sirach',51],['Baruch',5],
  ['Letter of Jeremiah',1],['Song of the Three Young Men',1],['Susanna',1],['Bel and the Dragon',1],
  ['1 Maccabees',16],['2 Maccabees',15],['1 Esdras',9],['Prayer of Manasseh',1],['3 Maccabees',7],
  ['4 Maccabees',18],['Psalm 151',1]];
const APOC_NAMES = new Set(APOC_BOOKS.map(([b]) => b));
const apocCache = {};
const apocKey = book => 'apoc:' + book;

async function apocFromDevice(book){
  if (apocCache[book]) return apocCache[book];
  try { const v = await DB.get(apocKey(book)); if (v && v.chapters) return (apocCache[book] = v.chapters); } catch(e){}
  return null;
}
async function apocWipe(){
  if (Player.voice === APOC_VOICE && Player.audio) Player.audio.pause();
  const saved = savedOf(APOC_VOICE);
  for (const [b, n] of APOC_BOOKS){
    delete apocCache[b]; try { await DB.del(apocKey(b)); } catch(e){}
    // a book whose download was stopped part way has chapters but no "saved" mark
    for (let c = 1; c <= n; c++){ try { await AudioDB.del(chapterKey(bookSlug(b), c, APOC_VOICE)); } catch(e){} }
    delete saved[b];
  }
  LS.set(voiceKey('audioSaved', APOC_VOICE), saved);
}
function apocMarkedBooks(){
  const ids = new Set([...State.marks.bookmarks.map(m => m.book),
    ...Object.keys(State.marks.highlights).map(k => k.split(':')[0])]);
  return [...ids].filter(isApocId).map(bibleBookOf).filter(Boolean);
}

/* Subscribers get the book; everyone else gets the sign-in sheet. */
async function apocBook(book){
  if (navigator.onLine !== false && Members.token){
    const ok = await Members.check();
    if (!ok && Members.member === false){ await apocWipe(); }
  }
  const have = await apocFromDevice(book);
  if (have && Members.member !== false) return have;
  if (!Members.token || !Members.member) return null;
  const d = await Members.call('/apocrypha/book/' + encodeURIComponent(book));
  try { await DB.put(apocKey(book), {chapters: d.chapters, at: Date.now()}); } catch(e){}
  return (apocCache[book] = d.chapters);
}
async function apocOpen(book, then){
  try {
    const ch = await apocBook(book);
    if (ch) return then(ch);
  } catch(e){ return toast(e.message); }
  memberSheet('The Apocrypha', () => apocOpen(book, then));
}

function apocPart(box){
  const unlocked = Members.member === true;
  box.append(el('h3','rule', 'Apocrypha' + (unlocked ? '' : ' 🔒')));
  box.append(el('p','hint', unlocked
    ? 'From the Septuagint (LXX2012). Part of your Kingdom Life subscription.'
    : 'From the Septuagint (LXX2012): Tobit, Judith, Sirach, the Maccabees and more. Part of the Kingdom Life subscription.'));
  const g = el('div','bible-books apoc-books');
  APOC_BOOKS.forEach(([name, chapters]) => {
    const btn = el('button', unlocked ? null : 'locked');
    btn.dataset.book = name;
    btn.append(el('span', 'bb-name', name));
    btn.append(el('span', 'bb-ch', chapters === 1 ? '1 chapter' : `${chapters} chapters`));
    btn.onclick = () => apocOpen(name, () => apocChapterSheet(name));
    g.append(btn);
  });
  box.append(g);
  if (Members.token && Members.member === null) Members.check().then(ok => { if (ok && State.view === 'bible') renderBible(); });
}

function apocChapterSheet(book){
  const n = (APOC_BOOKS.find(([b]) => b === book) || [0, 1])[1];
  if (n === 1) return openApocChapter(book, 1);
  sheet(book, body => {
    const g = el('div','grid');
    for (let c = 1; c <= n; c++){
      const b = el('button', null, String(c));
      if (Bible.apoc && Bible.book === book && Bible.chapter === c) b.classList.add('here');
      else if (readMarker(apocBibleId(book), c)) b.classList.add('read');
      b.onclick = () => { closeSheet(); openApocChapter(book, c); };
      g.append(b);
    }
    body.append(g);
    if (hasAudio(book)) body.append(audioSaveRow(book, n));
  });
}

async function openApocChapter(book, chNum, opts = {}){
  let chapters;
  try { chapters = await apocBook(book); } catch(e){ return toast(e.message); }
  if (!chapters) return memberSheet('The Apocrypha', () => openApocChapter(book, chNum, opts));
  const total = Object.keys(chapters).length;
  chNum = Math.max(1, Math.min(chNum, total));
  const ch = chapters[String(chNum)]; if (!ch) return;
  Bible.book = book; Bible.chapter = chNum; Bible.lxx = false; Bible.apoc = true;
  State.mode = 'bible'; hideVerseBar();
  markSeen(apocBibleId(book), chNum);

  const box = $('#bibleread-body'); box.innerHTML = '';
  box.append(el('p','kicker', APOC_TITLE));
  box.append(el('h2','chapter', `${book} ${chNum}`));
  box.append(el('p','hint lxx-note', APOC_NOTE));
  box.append(playerBar());
  if (navigator.onLine !== false && Members.token){
    Members.audioPass().catch(() => {});        // ready before they tap play
    if (!indexOf(APOC_VOICE)) loadAudioIndex(APOC_VOICE).then(paintPlayer);
  }
  const tools = el('div','bible-tools');
  const mine = el('button','ghost','❏ My marks');
  mine.onclick = () => { renderMarks(); go('marks'); };
  tools.append(mine);
  box.append(tools);
  box.append(el('p','hint bible-tip','Tap a verse to highlight, note, bookmark, or copy.'));

  const id = apocBibleId(book);
  Object.keys(ch).map(Number).sort((a,b) => a-b).forEach(v => {
    const d = el('div','verse');
    d.dataset.v = v;
    const hl = State.marks.highlights[vkey(id, chNum, v)];
    if (hl) d.dataset.hl = hl;
    d.append(el('span','vn', String(v)));
    d.append(document.createTextNode(ch[String(v)]));
    const bm = State.marks.bookmarks.find(b => b.book===id && b.chapter===chNum && b.verse===v);
    if (bm){
      const m = el('span','bm', bm.note ? '✎' : '❏');
      if (bm.note) m.onclick = e => { e.stopPropagation(); noteSheet(v, bm.ref || `${book} ${chNum}:${v}`); };
      d.append(m);
    }
    d.onclick = () => selectVerse(v, d);
    box.append(d);
  });

  // previous and next run through the Apocrypha in order, using books already on the device
  const i = APOC_BOOKS.findIndex(([b]) => b === book);
  const prev = chNum > 1 ? [book, chNum-1] : (i > 0 ? [APOC_BOOKS[i-1][0], APOC_BOOKS[i-1][1]] : null);
  const next = chNum < total ? [book, chNum+1] : (i < APOC_BOOKS.length-1 ? [APOC_BOOKS[i+1][0], 1] : null);
  Bible.prev = prev; Bible.next = next;
  const nav = el('div','bible-nav');
  const pb = el('button','ghost', prev ? `‹ ${prev[0]} ${prev[1]}` : '');
  pb.disabled = !prev; pb.onclick = () => prev && openApocChapter(prev[0], prev[1]);
  const nb = el('button','ghost', next ? `${next[0]} ${next[1]} ›` : '');
  nb.disabled = !next; nb.onclick = () => next && openApocChapter(next[0], next[1]);
  nav.append(pb, nb);
  box.append(nav);
  if (hasAudio(book) !== false) box.append(audioSaveRow(book, total));
  $('#prev-ch').disabled = !prev;
  $('#next-ch').disabled = !next;
  $('#prev-num').textContent = prev ? prev[1] : '';
  $('#next-num').textContent = next ? next[1] : '';

  go('bibleread', {replace: State.view === 'bibleread'});
  if (opts.verse){
    const n = box.querySelector(`.verse[data-v="${opts.verse}"]`);
    if (n) setTimeout(() => { n.scrollIntoView({block:'center'}); n.classList.add('found'); }, 60);
  }
  if (opts.play || Player.playing()) playChapter(book, chNum);
  else paintPlayer();
}

/* WEB / Septuagint switch, shown on Old Testament chapters */
function textRow(book, chNum){
  const row = el('div','text-row');
  row.append(el('span','hint','Text:'));
  [['web','WEB'], ['lxx','Septuagint']].forEach(([id, name]) => {
    const b = el('button', bibleText === id ? 'chip on' : 'chip', name);
    b.onclick = async () => {
      if (id === 'lxx' && !lxxInstalled()){
        if (!navigator.onLine) return toast('Connect to the internet once to download the Septuagint');
        if (!await installLxx(b)) return;
      }
      // the same verses sit under a different Psalm number in the Greek
      let c = chNum;
      if (book === 'Psalms') c = id === 'lxx' ? greekPsalm(chNum) : +String(hebrewPsalm(chNum)).split('–')[0];
      setBibleText(id);
      openBibleChapter(book, c, {keepScroll: book !== 'Psalms'});
    };
    row.append(b);
  });
  return row;
}
/* Hebrew Psalm number -> the Greek number */
function greekPsalm(n){
  n = +n;
  if (n <= 9 || n >= 148) return n;
  if (n === 10) return 9;
  if (n <= 146) return n - 1;
  return 146;
}

/* ── the player ───────────────────────────────────────────────────────────
   One audio element for the whole app, so listening carries on while the
   reader looks at something else. It plays the chapter it was started on;
   at the end it opens the next chapter and keeps going. */
const Player = {
  audio: null, book: null, chapter: null, url: null,
  playing(){ return !!(this.audio && !this.audio.paused && !this.audio.ended); },
  /* is the chapter it holds the one on screen, in the same text and voice? */
  here(){ return !!Bible.book && this.book === Bible.book && this.chapter === Bible.chapter && this.voice === voiceFor(Bible.book); },
};
const SPEEDS = [1, 1.25, 1.5, 0.75];

function playerEl(){
  if (Player.audio) return Player.audio;
  const a = new Audio();
  a.preload = 'none';
  a.playbackRate = LS.get('audioSpeed', 1);
  a.addEventListener('timeupdate', paintPlayer);
  a.addEventListener('play', paintPlayer);
  a.addEventListener('pause', paintPlayer);
  a.addEventListener('loadedmetadata', () => { a.playbackRate = LS.get('audioSpeed', 1); paintPlayer(); });
  a.addEventListener('ended', () => {
    const n = Player.here() ? Bible.next : null;
    if (n && State.view === 'bibleread') openBibleChapter(n[0], n[1], {play:true});
    else if (n) playChapter(n[0], n[1]);
    else paintPlayer();
  });
  a.addEventListener('error', () => {
    if (!Player.book) return;
    Members.pass = null;                         // a worn-out pass gets replaced on the next try
    Player.chapter = null;                       // so tapping play loads it again
    toast(navigator.onLine === false
      ? 'No signal. Save this book to your device to listen offline.'
      : 'That chapter’s audio could not be loaded right now');
    paintPlayer();
  });
  Player.audio = a;
  mediaSession();
  return a;
}

async function audioUrl(v, slug, ch){
  const u = `${v.base}/${slug}/${ch}.mp3`;
  return v.members ? `${u}?pass=${encodeURIComponent(await Members.audioPass())}` : u;
}
async function chapterSrc(book, ch, v = voiceFor(book)){
  try {
    const blob = await AudioDB.get(chapterKey(bookSlug(book), ch, v));
    if (blob) return {url: URL.createObjectURL(blob), local: true};
  } catch(e){}
  return {url: await audioUrl(v, bookSlug(book), ch), local: false};
}

async function playChapter(book, ch){
  const a = playerEl(), voice = voiceFor(book);
  if (hasAudio(book, voice) === false){ a.pause(); return paintPlayer(); }
  if (Player.book !== book || Player.chapter !== ch || Player.voice !== voice){
    let src;
    try { src = await chapterSrc(book, ch, voice); }
    catch(e){
      a.pause(); paintPlayer();
      return toast(navigator.onLine === false ? 'No signal. Save this book to your device to listen offline.' : e.message);
    }
    if (Player.url && Player.url.startsWith('blob:')) URL.revokeObjectURL(Player.url);
    Player.book = book; Player.chapter = ch; Player.voice = voice; Player.url = src.url;
    a.src = src.url;
  }
  try { await a.play(); } catch(e){ /* the error handler explains */ }
  if ('mediaSession' in navigator){
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: `${book} ${ch}`, artist: `${voice.of || 'World English Bible'} · ${voice.name}`, album: 'Kingdom Life Study',
        artwork: [{src:'icons/icon-512.png', sizes:'512x512', type:'image/png'}],
      });
    } catch(e){}
  }
  paintPlayer();
}

function mediaSession(){
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const step = dir => {
    const target = Player.here() ? (dir > 0 ? Bible.next : Bible.prev) : null;
    if (!target) return;
    if (State.view === 'bibleread') openBibleChapter(target[0], target[1], {play:true});
    else playChapter(target[0], target[1]);
  };
  try {
    ms.setActionHandler('play',  () => Player.audio && Player.audio.play());
    ms.setActionHandler('pause', () => Player.audio && Player.audio.pause());
    ms.setActionHandler('previoustrack', () => step(-1));
    ms.setActionHandler('nexttrack',     () => step(1));
    ms.setActionHandler('seekbackward', () => { if (Player.audio) Player.audio.currentTime -= 15; });
    ms.setActionHandler('seekforward',  () => { if (Player.audio) Player.audio.currentTime += 15; });
  } catch(e){}
}

const clock = t => {
  if (!isFinite(t) || t < 0) return '0:00';
  const m = Math.floor(t/60), s = Math.floor(t%60);
  return `${m}:${String(s).padStart(2,'0')}`;
};

function playerBar(){
  const bar = el('div','player');
  bar.id = 'player';
  const play = el('button','pl-play','▶');
  play.setAttribute('aria-label','Play');
  play.onclick = () => {
    const mine = Player.here();
    if (mine && Player.playing()) Player.audio.pause();
    else playChapter(Bible.book, Bible.chapter);
  };
  const back15 = el('button','pl-skip','↺15');
  back15.setAttribute('aria-label','Back 15 seconds');
  back15.onclick = () => { if (Player.audio) Player.audio.currentTime -= 15; };
  const mid = el('div','pl-mid');
  const label = el('div','pl-label','Listen to this chapter');
  const seek = el('input','pl-seek');
  seek.type = 'range'; seek.min = 0; seek.max = 1000; seek.value = 0;
  seek.setAttribute('aria-label','Position');
  seek.oninput = () => {
    const a = Player.audio;
    if (a && isFinite(a.duration)) a.currentTime = a.duration * seek.value / 1000;
  };
  mid.append(label, seek);
  const speed = el('button','pl-speed', LS.get('audioSpeed', 1) + '×');
  speed.setAttribute('aria-label','Playback speed');
  speed.onclick = () => {
    const cur = LS.get('audioSpeed', 1);
    const nxt = SPEEDS[(SPEEDS.indexOf(cur) + 1) % SPEEDS.length];
    LS.set('audioSpeed', nxt);
    if (Player.audio) Player.audio.playbackRate = nxt;
    speed.textContent = nxt + '×';
  };
  bar.append(play, back15, mid, speed);
  return bar;
}

function paintPlayer(){
  const bar = $('#player'); if (!bar) return;
  const a = Player.audio;
  const mine = a && Player.here();
  const playing = mine && Player.playing();
  const playBtn = $('.pl-play', bar);
  playBtn.textContent = playing ? '❚❚' : '▶';
  playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  const label = $('.pl-label', bar), seek = $('.pl-seek', bar);
  if (hasAudio(Bible.book) === false){
    bar.classList.add('off');
    label.textContent = 'No audio for this book yet';
    return;
  }
  bar.classList.remove('off');
  if (mine && isFinite(a.duration)){
    label.textContent = `${clock(a.currentTime)} / ${clock(a.duration)}`;
    if (document.activeElement !== seek) seek.value = Math.round(1000 * a.currentTime / a.duration) || 0;
  } else if (mine && playing){
    label.textContent = 'Loading…';
  } else {
    label.textContent = savedOf(voiceFor(Bible.book))[Bible.book] ? 'Listen (saved on this device)' : 'Listen to this chapter';
    seek.value = 0;
  }
}

/* ── choosing the voice ── */
function voiceLabel(){
  const names = textEdition === 'traditional' ? 'LORD, Jesus' : 'YHWH, Yahshua';
  return `Voice: ${audioVoice.name} · Names: ${names} ▾`;
}
function voiceRow(){
  const b = el('button','voice-pick');
  b.id = 'voice-pick';
  b.textContent = voiceLabel();
  b.onclick = voiceSheet;
  return b;
}
function voiceSheet(){
  sheet('Voice and names', body => {
    VOICES.forEach(v => {
      const o = el('button','voice-opt' + (v === audioVoice ? ' on' : ''));
      o.append(el('b', null, v.name), el('span', null, v.about));
      o.onclick = () => {
        const wasPlaying = Player.playing() && Player.here();
        closeSheet();
        if (v === audioVoice) return;
        setVoice(v.id);
        const match = v.id === 'williams' ? 'traditional' : 'restored';
        if (match !== textEdition){ setTextEdition(match); rerenderBibleText(); }
        const pick = $('#voice-pick'); if (pick) pick.textContent = voiceLabel();
        const save = $('#bibleread-body .audio-save');
        if (save && Bible.book){
          const total = scriptureCache && Object.keys(scriptureCache.books[Bible.book]).length;
          if (total) save.replaceWith(audioSaveRow(Bible.book, total));
        }
        if (wasPlaying) playChapter(Bible.book, Bible.chapter);
        else { if (Player.audio && Player.book) Player.audio.pause(); paintPlayer(); }
        toast(`Voice: ${v.name}`);
      };
      body.append(o);
    });
    body.append(el('p','hint','Books you save for offline are saved in the voice you had chosen. Saving in the other voice takes its own space.'));
    body.append(el('h3','rule','Names on screen'));
    body.append(el('p','hint','Picking a voice switches these to match it. You can also choose them yourself.'));
    TEXT_EDITIONS.forEach(e => {
      const o = el('button','voice-opt' + (e.id === textEdition ? ' on' : ''));
      o.append(el('b', null, e.name), el('span', null, e.about));
      o.onclick = () => {
        closeSheet();
        if (e.id === textEdition) return;
        setTextEdition(e.id); rerenderBibleText();
        toast(e.name);
      };
      body.append(o);
    });
  });
}
function rerenderBibleText(){
  if (!scriptureCache || !Bible.book) return;
  const ch = scriptureCache.books[Bible.book] && scriptureCache.books[Bible.book][String(Bible.chapter)];
  if (!ch) return;
  $$('#bibleread-body .verse').forEach(d => {
    const v = d.dataset.v;
    for (const n of d.childNodes){
      if (n.nodeType === 3){ n.textContent = shownText(Bible.book, Bible.chapter, v, ch[v]); break; }
    }
  });
  const pick = $('#voice-pick');
  if (pick) pick.textContent = voiceLabel();
}

/* ── saving a book's audio for offline ── */
function audioSaveRow(book, chapters){
  const row = el('div','audio-save');
  const v = voiceFor(book), idx = indexOf(v);
  const info = idx && idx.books && idx.books[book];
  const size = info && info.bytes ? ` · ${(info.bytes/1048576).toFixed(0)} MB` : '';
  const txt = el('p','hint');
  const btn = el('button','wide-btn');
  const busyKey = () => `${v.id}:${book}`;
  const paint = () => {
    if (Bible.busy[busyKey()]) return;
    if (savedOf(v)[book]){
      txt.textContent = 'This book’s audio is saved on this device and plays with no signal.';
      btn.textContent = 'Remove saved audio';
      btn.onclick = () => removeBookAudio(book, chapters, () => { paint(); paintAudioBadges(); });
    } else {
      txt.textContent = 'Audio streams when you have signal. Save it to listen offline.';
      btn.textContent = `Save ${book} audio for offline${size}`;
      btn.onclick = () => saveBookAudio(book, chapters, btn, () => { paint(); paintAudioBadges(); paintPlayer(); });
    }
  };
  paint();
  if (Bible.busy[busyKey()]){ btn.disabled = true; btn.textContent = 'Saving…'; }
  row.append(txt, btn);
  return row;
}

async function saveBookAudio(book, chapters, btn, done){
  const v = voiceFor(book), busyKey = `${v.id}:${book}`;
  if (Bible.busy[busyKey]) return;
  Bible.busy[busyKey] = true;
  btn.disabled = true;
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch(e){}
  const slug = bookSlug(book);
  try {
    for (let c = 1; c <= chapters; c++){
      btn.textContent = `Saving ${c} of ${chapters}…`;
      const key = chapterKey(slug, c, v);
      if (await AudioDB.get(key)) continue;   // a stopped download picks up where it left off
      const r = await fetch(await audioUrl(v, slug, c));
      if (!r.ok) throw new Error(`chapter ${c} (HTTP ${r.status})`);
      await AudioDB.put(key, await r.blob());
    }
    const saved = v === audioVoice || v.of ? savedOf(v) : LS.get(voiceKey('audioSaved', v), {});
    saved[book] = true; LS.set(voiceKey('audioSaved', v), saved);
    toast(`${book} audio saved for offline (${v.of || v.name})`);
  } catch(e){
    toast('Saving stopped at ' + (e.message || 'a chapter') + '. Tap again to finish.');
  } finally {
    Bible.busy[busyKey] = false;
    btn.disabled = false;
    done();
  }
}

async function removeBookAudio(book, chapters, done){
  const slug = bookSlug(book), v = voiceFor(book), saved = savedOf(v);
  for (let c = 1; c <= chapters; c++){ try { await AudioDB.del(chapterKey(slug, c, v)); } catch(e){} }
  delete saved[book]; LS.set(voiceKey('audioSaved', v), saved);
  toast('Saved audio removed');
  done();
}

/* ── wiring ───────────────────────────────────────────────────────────── */
function bindUI(){
  $('#btn-back').onclick = back;
  $('#btn-refresh').onclick = () => refreshCatalog();
  $('#btn-connect').onclick = connectSheet;
  $('#btn-ask').onclick = askSheet;
  $('#btn-support').onclick = supportSheet;
  loadFeatured();
  $$('.hub-btn').forEach(b => b.onclick = () => { if (b.dataset.url) return openLink(b.dataset.url); if (b.dataset.hub === 'printables') renderPrintables(); if (b.dataset.hub === 'devotional') renderDevotional(); if (b.dataset.hub === 'armor') renderArmor(); if (b.dataset.hub === 'year' && window.renderYear) renderYear(); if (b.dataset.hub === 'apps' && window.renderApps) renderApps(); go(b.dataset.hub); });
  $$('#connect-scope button').forEach(b =>
    b.onclick = () => showConnectPanel(b.dataset.panel));
  $('#btn-settings').onclick = settingsSheet;
  $('#btn-chapters').onclick = chapterSheet;
  $('#sheet-close').onclick = closeSheet;
  const popStep = d => { State.prefs.pop = Math.min(34, Math.max(14, (State.prefs.pop || 16) + d));
    savePrefs(); applyPrefs(); };
  $('#pop-minus').onclick = () => popStep(-2);
  $('#pop-plus').onclick  = () => popStep(2);
  $('#sheet').onclick = e => { if (e.target.id==='sheet') closeSheet(); };
  $('#vb-close').onclick = hideVerseBar;
  $$('#vb-actions button, .vb-actions button').forEach(b => b.onclick = () => verseAction(b.dataset.act));

  $('#prev-ch').onclick = () => { if (State.view==='bibleread'){ if (Bible.prev) openBibleChapter(...Bible.prev); return; }
    const i=State.book.chapters.findIndex(c=>c.num===State.chapter);
    if (i>0) openChapter(State.book.chapters[i-1].num); };
  $('#next-ch').onclick = () => { if (State.view==='bibleread'){ if (Bible.next) openBibleChapter(...Bible.next); return; }
    const i=State.book.chapters.findIndex(c=>c.num===State.chapter);
    if (i<State.book.chapters.length-1) openChapter(State.book.chapters[i+1].num); };

  // dim the chapter arrows while the page is moving, so they never sit over
  // the words being read, then bring them back as soon as it settles
  let scrollTimer;
  window.addEventListener('scroll', () => {
    document.body.classList.add('scrolling');
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => document.body.classList.remove('scrolling'), 550);
  }, {passive:true});

  // let the Android back button close what is open before leaving the screen
  const cap = window.Capacitor && window.Capacitor.Plugins;
  if (cap && cap.App){
    cap.App.addListener('backButton', () => {
      if (!$('#sheet').hidden) { closeSheet(); return; }
      if (!$('#verse-bar').hidden) { hideVerseBar(); return; }
      if (['library','search','marks','lex'].includes(State.view)) cap.App.exitApp();
      else back();
    });
  }

  $$('#tabbar button').forEach(b => b.onclick = () => {
    const v = b.dataset.go;
    if (v==='read'){
      if (State.chapter) { go('read', {keepScroll:true}); }
      else if (State.book) go('book');
      else go('library');
      return;
    }
    if (v==='marks') renderMarks();
    if (v==='lex') runLexSearch();
    go(v);
  });

  $('#q').addEventListener('input', debounce(runSearch, 180));
  $('#q-clear').onclick = () => { $('#q').value=''; runSearch(); };
  $$('#search-scope button').forEach(b => b.onclick = () => {
    $$('#search-scope button').forEach(x=>x.classList.remove('on')); b.classList.add('on'); runSearch(); });

  $('#lex-q').addEventListener('input', debounce(runLexSearch, 180));
  $('#lex-clear').onclick = () => { $('#lex-q').value=''; runLexSearch(); };
  $$('#lex-scope button').forEach(b => b.onclick = () => {
    $$('#lex-scope button').forEach(x=>x.classList.remove('on')); b.classList.add('on'); runLexSearch(); });

  // Every scripture citation anywhere in a topic study, in one listener, so a
  // handout with four hundred of them does not carry four hundred handlers.
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a.reflink[data-ref]');
    if (!a) return;
    e.preventDefault(); e.stopPropagation();
    showPassage(a.dataset.ref);
  });

  // Someone pasting a shared link into an app that is already open
  window.addEventListener('hashchange', () => {
    const id = readHash();
    if (id && State.topics.some(t => t.id === id)) openTopic(id);
  });

  $$('#marks-tabs button').forEach(b => b.onclick = () => {
    $$('#marks-tabs button').forEach(x=>x.classList.remove('on')); b.classList.add('on'); renderMarks(); });
  $('#export-marks').onclick = exportMarks;
  $('#import-marks').onclick = importMarks;

  document.addEventListener('keydown', e => {
    if (e.key==='Escape'){ closeSheet(); hideVerseBar(); }
    if ((State.view==='read' || State.view==='bibleread') && e.key==='ArrowRight') $('#next-ch').click();
    if ((State.view==='read' || State.view==='bibleread') && e.key==='ArrowLeft')  $('#prev-ch').click();
  });
}

document.addEventListener('DOMContentLoaded', boot);

/* ── Daily Devotional ──────────────────────────────────────────────────
   Thirty one days, one Proverbs chapter each, so the month carries it and
   a reader can start on any date. The days live in State.topics with the
   handouts, which is what gives them passage links, highlighting and notes
   without a second renderer.

   Progress is a board, not a streak. Squares fill in any order and nothing
   ever empties on its own, so there is no state in here that can tell
   somebody they failed. That is deliberate. */
const DEVOTIONAL = { days: [] };

/* Local copies: this module is appended outside the scope where the app's own
   el() and toast() live, so it cannot borrow them. */
function devEl(tag, cls, txt){
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt != null) n.textContent = txt;
  return n;
}
function devToast(msg){
  try { window.toast ? window.toast(msg) : console.log(msg); }
  catch(e){ console.log(msg); }
}

const DevStore = {
  get(k){ try { return localStorage.getItem(k); } catch(e){ return null; } },
  set(k,v){ try { localStorage.setItem(k,v); } catch(e){} }
};

function devRec(day, series){
  const raw = DevStore.get((series || 'devotional') + ':day:' + String(day).padStart(2,'0'));
  if (!raw) return {done:false, note:''};
  try { return JSON.parse(raw); } catch(e){ return {done:false, note:raw}; }
}
function devSave(day, rec, series){
  DevStore.set((series || 'devotional') + ':day:' + String(day).padStart(2,'0'), JSON.stringify(rec));
}
const devDone = () => DEVOTIONAL.days.filter(d => devRec(d.day).done).length;

/* Start over. Empties every square on one board so a reader can go through
   the month again. Notes are kept, the same as "Clear this day", so nothing
   anyone wrote is lost. Two taps rather than a browser confirm(): the first
   tap asks, the second within a few seconds does it. */
function devRestartRow(days, series, label, rerender){
  const row = devEl('div','topic-tools dev-restart');
  const btn = devEl('button','go', label);
  let armed = null;
  btn.onclick = () => {
    if (!armed){
      btn.textContent = 'Tap again to empty all ' + days.length + ' squares';
      armed = setTimeout(() => { armed = null; btn.textContent = label; }, 4000);
      return;
    }
    clearTimeout(armed); armed = null;
    days.forEach(d => {
      const rec = devRec(d.day, series);
      if (rec.done) devSave(d.day, {done:false, note:rec.note || ''}, series);
    });
    devToast('Board cleared. Your notes are kept.');
    rerender();
  };
  row.append(btn);
  return row;
}

/* Shown only to someone who has been away and has already started. It never
   names what was missed, because nothing was. */
function devReturnLine(){
  const last = DevStore.get('devotional:lastOpen');
  DevStore.set('devotional:lastOpen', String(Date.now()));
  if (!last || !devDone()) return null;
  const days = Math.floor((Date.now() - Number(last)) / 86400000);
  return days >= 7 ? 'Welcome back. Pick up anywhere you like.' : null;
}

async function loadDevotional(){
  if (DEVOTIONAL.days.length) return;
  try {
    const r = await fetch('devotional.json?v=' + (window.BUILD || Date.now()), {cache:'no-store'});
    const v = await r.json();
    DEVOTIONAL.days = Array.isArray(v && v.days) ? v.days : [];
    if (window.State && Array.isArray(window.State.topics))
      window.State.topics = window.State.topics.concat(DEVOTIONAL.days);
  } catch(e){ console.warn('devotional unavailable', e); }
}

function openDevotionalDay(id){
  const d = DEVOTIONAL.days.find(x => x.id === id);
  if (!d) return;
  try {
    if (window.State && Array.isArray(window.State.topics) &&
        !window.State.topics.some(t => t.id === id)) window.State.topics.push(d);
  } catch(e){}
  openTopic(id);
}

async function renderDevotional(){
  await loadDevotional();
  const board = document.getElementById('dev-board'), count = document.getElementById('dev-count'), ret = document.getElementById('dev-return');
  if (!board) return;
  board.innerHTML = '';

  if (!DEVOTIONAL.days.length){
    board.append(devEl('p','empty','The devotional is not in this build.'));
    if (count) count.textContent = '';
    return;
  }

  const done = devDone();
  if (count) count.textContent = done + ' of ' + DEVOTIONAL.days.length + ' days';

  if (ret){
    const msg = renderDevotional._msg !== undefined
      ? renderDevotional._msg : (renderDevotional._msg = devReturnLine());
    ret.hidden = !(msg && done < DEVOTIONAL.days.length);
    ret.innerHTML = '';
    if (!ret.hidden){
      ret.className = 'dev-return';
      ret.append(devEl('p', null, msg));
      ret.append(devEl('p','hint','The days fill in any order. Nothing resets on its own.'));
    }
  }

  const grid = devEl('div','dev-grid');
  DEVOTIONAL.days.forEach(d => {
    const rec = devRec(d.day);
    const b = devEl('button', 'dev-sq' + (rec.done ? ' done' : ''), String(d.day));
    b.setAttribute('aria-label',
      'Day ' + d.day + ', ' + d.subtitle + (rec.done ? ', completed' : ''));
    b.onclick = () => openDevotionalDay(d.id);
    grid.append(b);
  });
  board.append(grid);

  if (done === DEVOTIONAL.days.length){
    const f = devEl('div','dev-finish');
    f.append(devEl('p', null, 'All 31 days are filled. Start again at day one, or go back to any day and add to what you wrote.'));
    board.append(f);
  }
  if (done > 0)
    board.append(devRestartRow(DEVOTIONAL.days, 'devotional',
      done === DEVOTIONAL.days.length ? 'Start the 31 days again' : 'Start over',
      renderDevotional));
}

/* The share hands over the card image and the text together. The URL rides in
   the text because a PNG cannot carry a link, and it stays printed on the card
   as well for the platforms that drop the text. */
function devotionalTools(t){
  const bar = devEl('div','topic-tools');
  const share = devEl('button','go solid', 'Share this day');
  share.onclick = async () => {
    const data = {title: (t.series === 'armor' ? 'Armor of Elohim, ' : t.series === 'year' ? 'Through the Year, ' : 'Kingdom Life Daily Devotional, ') + t.title,
                  text: t.shareText};
    const name = (t.series || 'day') + '-' + String(t.day).padStart(2,'0') + '.png';
    let blob = null;
    try {
      // Through the Year draws its card on the phone; the other devotionals ship a PNG.
      if (t.series === 'year' && window.KLYearCard) blob = await window.KLYearCard(t);
      else { const r = await fetch(t.card); if (r.ok) blob = await r.blob(); }
    } catch(e){}

    // In the Android app the WebView has no share sheet, so the card is saved to
    // the app's cache and handed to Android's own share sheet (Facebook,
    // Messages, WhatsApp...). Closing the sheet is not an error.
    const P = window.Capacitor && window.Capacitor.Plugins;
    if (P && P.Share){
      try {
        let files;
        if (blob && P.Filesystem){
          const b64 = await new Promise((res, rej) => { const fr = new FileReader();
            fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
          const w = await P.Filesystem.writeFile({path: name, data: b64, directory: 'CACHE'});
          files = [w.uri];
        }
        await P.Share.share({title: data.title, text: data.text, files, dialogTitle: 'Share this day'});
        return;
      } catch(e){
        if (/cancel/i.test(String(e && (e.message || e)))) return;
      }
    }

    // Browsers (Chrome on Android, Safari on iPhone) share the picture directly.
    try {
      if (blob && navigator.canShare){
        const file = new File([blob], name, {type:'image/png'});
        if (navigator.canShare({files:[file]})) data.files = [file];
      }
    } catch(e){}
    try { await navigator.share(data); return; }
    catch(e){ if (e && e.name === 'AbortError') return; }

    // Nothing to share with: save the picture and copy the words.
    if (blob){
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    try { await navigator.clipboard.writeText(t.shareText); devToast(blob ? 'Card saved and words copied' : 'Copied'); }
    catch(e2){ devToast(blob ? 'Card saved' : 'Sharing is not available here'); }
  };
  bar.append(share);
  return bar;
}

/* Today's Step, with the answer kept. Saving is also what fills the square,
   so there is one action rather than a save and a separate tick. */
function devotionalFooter(t){
  const wrap = devEl('div','dev-step');
  const rec = devRec(t.day, t.series);

  const ta = document.createElement('textarea');
  ta.className = 'dev-note';
  ta.placeholder = 'Write your answer here.';
  ta.value = rec.note || '';
  wrap.append(ta);

  const row = devEl('div','topic-tools');
  const save = devEl('button','go solid', rec.done ? 'Save note' : 'I did this');
  save.onclick = () => {
    devSave(t.day, {done:true, note:ta.value, at:Date.now()}, t.series);
    devToast('Saved');
    save.textContent = 'Save note';
    if (!clear.parentNode) row.append(clear);
  };
  const clear = devEl('button','go','Clear this day');
  clear.onclick = () => {
    devSave(t.day, {done:false, note:ta.value}, t.series);
    devToast('Cleared');
    save.textContent = 'I did this';
    clear.remove();
  };
  row.append(save);
  if (rec.done) row.append(clear);
  wrap.append(row);

  const backRow = devEl('div','topic-tools');
  const isArmor = t.series === 'armor', isYear = t.series === 'year';
  const back = devEl('button','go', isArmor ? 'Back to the 7 days' : isYear ? 'Back to Through the Year' : 'Back to the 31 days');
  back.onclick = () => {
    if (isArmor){ renderArmor(); go('armor'); }
    else if (isYear){ renderYear(); go('year'); }
    else { renderDevotional(); go('devotional'); }
  };
  backRow.append(back);
  wrap.append(backRow);

  return wrap;
}

/* Its own handler rather than data-hub, so this does not depend on however
   the other hub buttons happen to be bound. */

/* ── Armor of Elohim ─────────────────────────────────────────────────
   Seven days, one piece of armor a day, prayer forward. Same reader and
   the same kind of board as the 31 days, with its own progress keys
   (armor:day:NN) so the two never touch each other. */
const ARMOR = { days: [] };
const armorDone = () => ARMOR.days.filter(d => devRec(d.day, 'armor').done).length;

async function loadArmor(){
  if (!ARMOR.days.length){
    try {
      const r = await fetch('armor.json?v=' + (window.BUILD || Date.now()), {cache:'no-store'});
      const v = await r.json();
      ARMOR.days = Array.isArray(v && v.days) ? v.days : [];
    } catch(e){ console.warn('armor devotional unavailable', e); }
  }
  ARMOR.days.forEach(d => {
    if (!State.topics.some(t => t.id === d.id)) State.topics.push(d);
  });
}

async function renderArmor(){
  await loadArmor();
  const board = document.getElementById('armor-board');
  const count = document.getElementById('armor-count');
  if (!board) return;
  board.innerHTML = '';

  if (!ARMOR.days.length){
    board.append(devEl('p','empty','This devotional is not in this build.'));
    if (count) count.textContent = '';
    return;
  }

  const done = armorDone();
  if (count) count.textContent = done + ' of ' + ARMOR.days.length + ' days';

  const grid = devEl('div','dev-grid');
  ARMOR.days.forEach(d => {
    const rec = devRec(d.day, 'armor');
    const b = devEl('button', 'dev-sq' + (rec.done ? ' done' : ''), String(d.day));
    b.setAttribute('aria-label',
      'Day ' + d.day + ', ' + d.subtitle + (rec.done ? ', completed' : ''));
    b.onclick = () => openTopic(d.id);
    grid.append(b);
  });
  board.append(grid);

  const list = devEl('div','armor-list');
  ARMOR.days.forEach(d => {
    const row = devEl('button','armor-row' + (devRec(d.day, 'armor').done ? ' done' : ''));
    row.append(devEl('b', null, 'Day ' + d.day));
    row.append(devEl('span', null, d.subtitle));
    row.onclick = () => openTopic(d.id);
    list.append(row);
  });
  board.append(list);

  if (done === ARMOR.days.length){
    const f = devEl('div','dev-finish');
    f.append(devEl('p', null, 'All seven days are filled. Keep praying the full armor every morning, and come back to any day whenever you need it.'));
    board.append(f);
  }
  if (done > 0)
    board.append(devRestartRow(ARMOR.days, 'armor',
      done === ARMOR.days.length ? 'Start the 7 days again' : 'Start over',
      renderArmor));
}


/* What year.js (Through the Year and More from Kingdom Life) uses from here.
   Everything above lives inside this one closure, so it is handed over by name. */
window.KLS = { State, go, openTopic, devRec, openLink, toast };

})();
