/* Kingdom Life Study: Through the Year, daily reminders, and More from
   Kingdom Life.

   Through the Year is a devotional for every day of the biblical year. The
   year starts at Aviv and the months follow the sighted new moon, so a day is
   found by its biblical date (Month 1, Day 14) rather than by January dates.
   The month dates come from the same calculator the Sabbath & Feast Days app
   uses (cal/), with the same settings (year/calendar.json), and corrections from year/calendar.json for months that were
   actually sighted on a different day.

   Three plans, the reader picks one:
     proverbs  keyed "month-day". The Proverbs chapter is the day of the month,
               and the last day of every month reads whatever chapters are left,
               so Proverbs 31 is never skipped in a 29 day month.
     bible     keyed by day of the year (1 to 355). In a 13 month year the
               extra month is catch-up and review.
     themed    keyed "month-day", one theme per month (plans.json).
   On a feast day the feast entry (year/feasts.json) replaces the plan's day.

   A day that has not been written yet still opens: it shows its readings and
   a short note, so the plans work from day one and fill in as entries land.

   Reminders only run inside the Android app, through Capacitor's
   LocalNotifications plugin. The next 14 days are scheduled on the phone
   every time the app opens, so they keep coming with no signal and no server.
   The web edition shows the same devotional without the reminders. */
(() => {
'use strict';

const DAY = 86400000;
const JERUSALEM = {lat: 31.7683, lon: 35.2137};
const BOOT_HASH = location.hash;
const Y = {plans: null, cal: null, feasts: null, files: {}, years: {}};

const $id = id => document.getElementById(id);
function mk(tag, cls, txt){
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt != null) n.textContent = txt;
  return n;
}
const store = {
  get(k, d){ try { const v = localStorage.getItem('year:' + k); return v == null ? d : JSON.parse(v); } catch(e){ return d; } },
  set(k, v){ try { localStorage.setItem('year:' + k, JSON.stringify(v)); } catch(e){} }
};
const prefs = () => Object.assign({plan: 'proverbs', notify: false, time: '06:00'}, store.get('prefs', {}));
const savePrefs = p => store.set('prefs', p);
const pad = n => String(n).padStart(2, '0');
const K = () => window.KLS || {};
const say = msg => { try { (K().toast || console.log)(msg); } catch(e){} };

async function getJSON(path){
  const r = await fetch(path + '?v=' + (window.BUILD || Date.now()), {cache: 'no-store'});
  if (!r.ok) throw new Error(path + ' ' + r.status);
  return r.json();
}

async function load(){
  if (!Y.plans){
    const [plans, cal, feasts] = await Promise.all([
      getJSON('year/plans.json'), getJSON('year/calendar.json'),
      getJSON('year/feasts.json').catch(() => ({entries: {}}))]);
    Y.plans = plans; Y.cal = cal; Y.feasts = feasts.entries || {};
  }
  const plan = prefs().plan;
  if (!Y.files[plan]){
    const p = Y.plans.plans.find(x => x.id === plan) || Y.plans.plans[0];
    try { Y.files[plan] = await getJSON(p.file); }
    catch(e){ Y.files[plan] = {entries: {}}; console.warn('plan unavailable', e); }
  }
}

/* ── the biblical date ─────────────────────────────────────────────────── */
// Dates are handled as whole day numbers (days since 1970 in UTC) so time
// zones and daylight saving never move a day.
const dayNum = d => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
const fromISO = s => { const [y, m, d] = s.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY); };
const dnDate = n => { const u = new Date(n * DAY); return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate()); };
const weekday = n => new Date(n * DAY).getUTCDay();

function predictedStarts(gy){
  if (!window.Feasts) return null;
  const place = Y.cal.place && Y.cal.place.lat != null ? Y.cal.place : JERUSALEM;
  const yr = window.Feasts.buildYear(gy, place, Y.cal.settings || {method: 'sighted'});
  return yr && yr.months ? yr.months.map(m => dayNum(m.date)) : null;
}

/* Month 1 to 12 or 13 of the biblical year that begins in the spring of gy,
   as the day number of each month's Day 1, plus the day the next year begins. */
function yearOf(gy){
  if (Y.years[gy] !== undefined) return Y.years[gy];
  const fix = Y.cal.months || {};
  const starts = predictedStarts(gy);
  const next = predictedStarts(gy + 1);
  if (!starts || !next){ Y.years[gy] = null; return null; }
  starts.forEach((_, i) => { const o = fix[gy + '-' + (i + 1)]; if (o) starts[i] = fromISO(o); });
  const end = fix[(gy + 1) + '-1'] ? fromISO(fix[(gy + 1) + '-1']) : next[0];
  const months = starts.filter(s => s < end);
  const feasts = {};
  const on = (m, d) => months[m - 1] + d - 1;
  if (months.length >= 7){
    feasts[on(1, 14)] = 'passover';
    feasts[on(1, 15)] = 'unleavened-first';
    feasts[on(1, 21)] = 'unleavened-last';
    let ff = on(1, 16);
    for (let d = 16; d <= 22; d++) if (weekday(on(1, d)) === 0){ ff = on(1, d); break; }
    feasts[ff] = 'firstfruits';           // the day after the weekly Sabbath (Leviticus 23:11)
    feasts[ff + 49] = 'shavuot';          // fifty days counted from Firstfruits
    feasts[on(7, 1)] = 'trumpets';
    feasts[on(7, 10)] = 'atonement';
    feasts[on(7, 15)] = 'tabernacles-first';
    feasts[on(7, 22)] = 'eighth-day';
  }
  Y.years[gy] = {gy, months, end, feasts, on};
  return Y.years[gy];
}

/* The biblical date of a calendar day. The devotional follows the daylight
   date: the morning's reading is for the day that is in its daylight hours. */
function bdate(n){
  const gYear = dnDate(n).getFullYear();
  for (const gy of [gYear - 1, gYear]){
    const yr = yearOf(gy);
    if (!yr || n < yr.months[0] || n >= yr.end) continue;
    let i = yr.months.length - 1;
    while (yr.months[i] > n) i--;
    const nextStart = yr.months[i + 1] || yr.end;
    const m = i + 1, d = n - yr.months[i] + 1;
    const res = {n, gy, m, d, len: nextStart - yr.months[i], count: yr.months.length,
                 yearDay: n - yr.months[0] + 1, feast: yr.feasts[n] || null, during: null};
    if (m === 1 && d >= 16 && d <= 20) res.during = 'Unleavened Bread, day ' + (d - 14) + ' of 7';
    if (m === 7 && d >= 16 && d <= 21) res.during = 'Sukkot (Tabernacles), day ' + (d - 14) + ' of 7';
    return res;
  }
  return null;
}

/* ── what a day holds ──────────────────────────────────────────────────── */
function proverbsFor(b){
  if (b.d >= 31) return [];
  if (b.d < b.len) return ['Proverbs ' + b.d];
  const out = [];
  for (let c = b.d; c <= 31; c++) out.push('Proverbs ' + c);   // the month's last day reads the rest
  return out;
}

function resolve(plan, b){
  const pl = Y.plans.plans.find(x => x.id === plan) || Y.plans.plans[0];
  const file = Y.files[plan] || {entries: {}};
  const r = {plan, planTitle: pl.title, b, entry: null, readings: [], theme: null, label: null};
  if (b.feast){
    const f = Y.plans.feasts[b.feast] || {name: b.feast};
    r.entry = Y.feasts[b.feast] || null;
    r.label = f.name;
    r.readings = [f.ref].filter(Boolean);
    r.feast = true;
    return r;
  }
  if (plan === 'bible'){
    if (b.yearDay <= (file.days || 355)){
      const e = file.entries[String(b.yearDay)] || {};
      r.readings = e.readings || [];
      r.entry = e.sections ? e : null;
    } else {
      r.label = 'Catch-up and review';
      r.entry = file.entries.catchup || null;
    }
    return r;
  }
  const e = file.entries[b.m + '-' + b.d];
  r.entry = e && e.sections ? e : null;
  if (plan === 'proverbs') r.readings = proverbsFor(b);
  if (plan === 'themed') r.theme = (Y.plans.themes || {})[String(b.m)] || null;
  if (e && e.readings) r.readings = e.readings;
  return r;
}

const dateWords = n => dnDate(n).toLocaleDateString(undefined, {month: 'long', day: 'numeric', year: 'numeric'});
const bWords = b => 'Month ' + b.m + ', Day ' + b.d;

function topicId(plan, b){ return ['yr', plan, b.gy, b.m, b.d].join('-'); }

/* A day as a topic, so the app's own reader gives it passage links,
   highlighting, notes, the share button and Today's Step. */
function asTopic(r){
  const b = r.b, e = r.entry || {};
  const sections = (e.sections || []).slice();
  if (r.readings.length && !sections.some(s => s.kicker === "TODAY'S READING"))
    sections.unshift({kicker: "TODAY'S READING", heading: r.readings.length > 1 ? 'Read these today' : 'Read this today',
                      blocks: [{t: 'l', items: r.readings, k: 'read-' + b.m + '-' + b.d}]});
  if (!r.entry)
    sections.push({kicker: 'COMING SOON', heading: 'This day is still being written',
                   blocks: [{t: 'p', k: 'soon', v: 'Read today\'s passage slowly, ask the Father what He wants you to see in it, and write it below. The devotional for this day is on its way.'}]});
  if (!sections.some(s => s.kicker === "TODAY'S STEP"))
    sections.push({kicker: "TODAY'S STEP", heading: 'One Thing Today',
                   blocks: [{t: 'p', k: 'step', v: e.step || 'Write down one thing YHWH showed you in today\'s reading, and one way you will walk it out today.'}]});
  const subtitle = e.subtitle || r.label || r.theme || r.planTitle || '';
  return {
    id: topicId(r.plan, b),
    day: r.plan + '-' + b.gy + '-' + pad(b.m) + '-' + pad(b.d),
    series: 'year',
    title: bWords(b) + (r.feast ? ': ' + r.label : ''),
    subtitle: subtitle + (b.during ? (subtitle ? ' · ' : '') + b.during : ''),
    lede: e.lede || '',
    note: e.note || '',
    card: e.card || '',
    shareText: e.shareText || ((e.lede ? e.lede + '\n\n' : '') +
      'Through the Year, ' + bWords(b) + '\n\nhttps://app.kingdom-life-ministry.com'),
    sections
  };
}

async function openDay(n){
  await load();
  const b = bdate(n);
  if (!b){ say('That date is outside the calendar'); return; }
  const t = asTopic(resolve(prefs().plan, b));
  const st = K().State;
  const i = st.topics.findIndex(x => x.id === t.id);
  if (i >= 0) st.topics[i] = t; else st.topics.push(t);
  K().openTopic(t.id);
}

/* A shared link or a reload lands on #topic/yr-plan-gy-m-d. */
async function openFromId(id){
  const m = /^yr-(\w+)-(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(id || '');
  if (!m) return false;
  await load();
  const yr = yearOf(+m[2]);
  if (!yr || !yr.months[+m[3] - 1]) return false;
  const p = prefs();
  if (p.plan !== m[1] && Y.plans.plans.some(x => x.id === m[1])){ p.plan = m[1]; savePrefs(p); await load(); }
  await openDay(yr.on(+m[3], +m[4]));
  return true;
}

/* ── the screen ───────────────────────────────────────────────────────── */
async function renderYear(){
  const host = $id('year-body');
  if (!host) return;
  host.innerHTML = '';
  try { await load(); }
  catch(e){ host.append(mk('p', 'empty', 'Through the Year needs a connection the first time it opens.')); return; }

  const p = prefs();
  const today = dayNum(new Date());
  const b = bdate(today);
  if (!b){ host.append(mk('p', 'empty', 'The calendar could not work out today\'s date.')); return; }
  const r = resolve(p.plan, b);

  const head = mk('div', 'year-today');
  head.append(mk('p', 'kicker', dateWords(today)));
  head.append(mk('h3', 'year-date', bWords(b) + (b.count === 13 && b.m === 13 ? ' (the added month)' : '')));
  if (r.label) head.append(mk('p', 'year-feast', r.label));
  if (b.during) head.append(mk('p', 'year-feast', b.during));
  const line = r.entry && r.entry.subtitle ? r.entry.subtitle : (r.theme || r.readings.join(', '));
  if (line) head.append(mk('p', 'hint', line));
  const open = mk('button', 'go solid', 'Open today\'s devotional');
  open.onclick = () => openDay(today);
  const row = mk('div', 'topic-tools');
  row.append(open);
  head.append(row);
  host.append(head);

  host.append(mk('h3', 'rule', 'Your plan'));
  const seg = mk('div', 'year-plans');
  Y.plans.plans.forEach(pl => {
    const btn = mk('button', 'year-plan' + (pl.id === p.plan ? ' on' : ''));
    btn.append(mk('b', null, pl.title), mk('i', null, pl.sub));
    btn.onclick = async () => { const q = prefs(); q.plan = pl.id; savePrefs(q); await load(); renderYear(); schedule(); };
    seg.append(btn);
  });
  host.append(seg);

  host.append(mk('h3', 'rule', 'This month'));
  const grid = mk('div', 'dev-grid');
  const yr = yearOf(b.gy);
  for (let d = 1; d <= b.len; d++){
    const n = yr.months[b.m - 1] + d - 1;
    const rec = K().devRec(p.plan + '-' + b.gy + '-' + pad(b.m) + '-' + pad(d), 'year');
    const sq = mk('button', 'dev-sq' + (rec.done ? ' done' : '') + (n === today ? ' today' : '') + (yr.feasts[n] ? ' feast' : ''), String(d));
    sq.setAttribute('aria-label', 'Month ' + b.m + ', day ' + d + (yr.feasts[n] ? ', a feast day' : '') + (rec.done ? ', completed' : ''));
    sq.onclick = () => openDay(n);
    grid.append(sq);
  }
  host.append(grid);
  host.append(mk('p', 'hint', 'Tap any day. Squares fill as you mark days done, in any order, and nothing resets.'));

  host.append(mk('h3', 'rule', 'Daily reminder'));
  host.append(reminderPanel());

  host.append(mk('p', 'hint year-about',
    'Months follow the first crescent sighted from ' + ((Y.cal.place && Y.cal.place.name) || 'Jerusalem') +
    ', and the year begins at Aviv, the same as the Sabbath & Feast Days app. ' +
    'A month that has not been sighted yet is predicted and can move by a day.'));
}

function reminderPanel(){
  const wrap = mk('div', 'year-remind');
  if (!notifier()){
    wrap.append(mk('p', 'hint', 'Daily reminders come with the Android app. Here you can open today\'s devotional any time.'));
    return wrap;
  }
  const p = prefs();
  const row = mk('div', 'topic-tools');
  const toggle = mk('button', 'go' + (p.notify ? '' : ' solid'), p.notify ? 'Turn reminders off' : 'Remind me every day');
  const time = document.createElement('input');
  time.type = 'time'; time.value = p.time; time.className = 'year-time';
  time.setAttribute('aria-label', 'Reminder time');
  toggle.onclick = async () => {
    const q = prefs();
    if (!q.notify){
      const ok = await askPermission();
      if (!ok){ say('Notifications are off for this app in your phone settings'); return; }
    }
    q.notify = !q.notify; savePrefs(q);
    await schedule();
    say(q.notify ? 'You will get today\'s devotional at ' + q.time : 'Reminders off');
    renderYear();
  };
  time.onchange = async () => { const q = prefs(); q.time = time.value || '06:00'; savePrefs(q); await schedule(); say('Reminder time saved'); };
  row.append(toggle);
  if (p.notify) row.append(time);
  wrap.append(row);
  return wrap;
}

/* ── reminders (Android app only) ─────────────────────────────────────── */
function notifier(){
  const C = window.Capacitor;
  if (!C || !C.isNativePlatform || !C.isNativePlatform()) return null;
  return (C.Plugins && C.Plugins.LocalNotifications) ||
         (C.registerPlugin ? C.registerPlugin('LocalNotifications') : null);
}

async function askPermission(){
  const ln = notifier();
  if (!ln) return false;
  try {
    let s = await ln.checkPermissions();
    if (s.display !== 'granted') s = await ln.requestPermissions();
    return s.display === 'granted';
  } catch(e){ return false; }
}

const FIRST_ID = 7100, AHEAD = 14;

async function schedule(){
  const ln = notifier();
  if (!ln) return;
  try {
    const ids = [];
    for (let i = 0; i < AHEAD; i++) ids.push({id: FIRST_ID + i});
    await ln.cancel({notifications: ids});
    const p = prefs();
    if (!p.notify) return;
    const s = await ln.checkPermissions();
    if (s.display !== 'granted') return;
    await load();
    const [hh, mm] = (p.time || '06:00').split(':').map(Number);
    const now = new Date(), today = dayNum(now), list = [];
    for (let i = 0; i < AHEAD; i++){
      const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, hh, mm, 0);
      if (at <= now) continue;
      const b = bdate(today + i);
      if (!b) continue;
      const r = resolve(p.plan, b);
      const e = r.entry || {};
      const body = r.feast ? r.label + '. ' + (e.subtitle || 'Open today\'s devotional.')
        : (e.subtitle || r.theme || r.label || r.readings.join(', ') || 'Open today\'s devotional.');
      list.push({id: FIRST_ID + i, title: 'Today\'s devotional: ' + bWords(b), body,
                 schedule: {at, allowWhileIdle: true}, extra: {yr: topicId(p.plan, b)}});
    }
    if (list.length) await ln.schedule({notifications: list});
  } catch(e){ console.warn('reminders not scheduled', e); }
}

function listen(){
  const ln = notifier();
  if (!ln || !ln.addListener) return;
  ln.addListener('localNotificationActionPerformed', a => {
    const id = a && a.notification && a.notification.extra && a.notification.extra.yr;
    if (id) openFromId(id).then(ok => { if (!ok) { renderYear(); K().go('year'); } });
  });
}

/* ── More from Kingdom Life ───────────────────────────────────────────── */
async function renderApps(){
  const host = $id('apps-list');
  if (!host) return;
  host.innerHTML = '';
  let apps = [];
  try { apps = (await getJSON('apps.json')).apps || []; } catch(e){}
  if (!apps.length){ host.append(mk('p', 'empty', 'Connect once to see our other apps.')); return; }
  const nav = mk('div', 'hub-nav');
  apps.forEach(a => {
    const url = a.status === 'live' ? a.play : a.status === 'testing' ? (a.tester || a.play) : a.web;
    if (!url) return;
    const btn = mk('button', 'hub-btn');
    const icon = mk('span', 'hub-icon', a.icon || '📱'); icon.setAttribute('aria-hidden', 'true');
    const text = mk('span', 'hub-text');
    const note = a.status === 'testing' ? ' · Testing now: tap to join as a tester'
               : a.status === 'live' ? ' · Get it on Google Play' : '';
    text.append(mk('b', null, a.name), mk('i', null, (a.sub || '') + note));
    const goArrow = mk('span', 'hub-go', '↗'); goArrow.setAttribute('aria-hidden', 'true');
    btn.append(icon, text, goArrow);
    btn.onclick = () => (K().openLink ? K().openLink(url) : window.open(url, '_blank'));
    nav.append(btn);
  });
  host.append(nav);
}

/* ── start ─────────────────────────────────────────────────────────────── */
async function start(){
  // Hidden until plans.json says "live": true, so it can be tested on the real
  // site first. Opening the app once with #year-preview shows it on that device.
  if (BOOT_HASH === '#year-preview') store.set('preview', true);
  try { await load(); } catch(e){}
  // Inside the APK there is no address bar to type #year-preview into, so
  // tapping the Devotionals heading seven times in a row does the same.
  const h2 = document.querySelector('#view-devotionals h2');
  if (h2){
    let taps = 0, timer = null;
    h2.addEventListener('click', () => {
      taps++; clearTimeout(timer); timer = setTimeout(() => { taps = 0; }, 1500);
      if (taps >= 7){ taps = 0; const on = !store.get('preview', false); store.set('preview', on);
        say(on ? 'Through the Year preview on. Reopen the app.' : 'Preview off'); }
    });
  }
  const live = (Y.plans && Y.plans.live) || store.get('preview', false);
  const btn = $id('hub-year');
  if (btn) btn.hidden = !live;
  if (!live) return;
  listen();
  schedule();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(); });
  // A shared day or a tapped reminder: wait for the app to finish starting,
  // then open the day over whatever screen it landed on.
  const h = BOOT_HASH.replace(/^#topic\//, '');
  if (/^yr-/.test(h)){
    for (let i = 0; i < 40 && !(K().State && K().State.view); i++)
      await new Promise(r => setTimeout(r, 250));
    openFromId(h);
  }
}

window.renderYear = renderYear;
window.renderApps = renderApps;
window.YearDevotional = {bdate, dayNum, openDay, schedule, resolve, load, yearOf};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(start, 300));
else setTimeout(start, 300);
})();
