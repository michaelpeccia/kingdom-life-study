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
    // The plan's own reading for this day still shows, so Bible in a Year and
    // Proverb + Psalm readers don't lose chapters on feast days.
    if (plan === 'bible'){
      const e = file.entries[String(b.yearDay)] || {};
      r.planReadings = e.readings || [];
    } else if (plan === 'proverbs') r.planReadings = proverbsFor(b);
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
  if (r.planReadings && r.planReadings.length)
    sections.push({kicker: 'ALSO IN YOUR PLAN', heading: 'Today\'s ' + r.planTitle + ' reading',
                   blocks: [{t: 'l', items: r.planReadings, k: 'plan-' + b.m + '-' + b.d}]});
  (Y.plans.common || []).forEach(s => sections.push(s));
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
    bg: e.bg || '', cardVerse: e.cardVerse || '', cardRef: e.cardRef || '', line: e.line || '',
    cardKicker: r.feast ? r.label : bWords(b),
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


/* ── share cards ──────────────────────────────────────────────────────────
   Drawn on the phone when someone taps Share, so only the background photos
   are hosted, not a picture for every day. year/bg/<bg>.jpg behind the text,
   the real logo from year/bg/logo.png, and the plain navy card when a photo
   isn't there yet. */
function loadImg(src){
  return new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null);
    i.src = src + '?v=' + (window.BUILD || 1); });
}
function wrap(ctx, text, maxW){
  const words = text.split(/\s+/), lines = []; let cur = '';
  words.forEach(w => { const t = cur ? cur + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && cur){ lines.push(cur); cur = w; } else cur = t; });
  if (cur) lines.push(cur);
  return lines;
}
async function makeCard(t){
  const S = 1080, c = document.createElement('canvas'); c.width = c.height = S;
  const x = c.getContext('2d');
  const dir = (Y.plans && Y.plans.cards && Y.plans.cards.folder) || 'year/bg/';
  const [bg, logo] = await Promise.all([t.bg ? loadImg(dir + t.bg + '.jpg') : null,
                                        loadImg((Y.plans && Y.plans.cards && Y.plans.cards.logo) || dir + 'logo.png')]);
  if (bg){
    const k = Math.max(S / bg.width, S / bg.height), w = bg.width * k, h = bg.height * k;
    const f = ((Y.plans && Y.plans.cards && Y.plans.cards.focus) || {})[t.bg] || [0.5, 0.5];
    const ox = Math.min(0, Math.max(S - w, S / 2 - f[0] * w)), oy = Math.min(0, Math.max(S - h, S / 2 - f[1] * h));
    x.drawImage(bg, ox, oy, w, h);
    const dim = ((Y.plans && Y.plans.cards && Y.plans.cards.dim) || {})[t.bg];
    x.fillStyle = 'rgba(12,14,34,' + (dim != null ? dim : 0.42) + ')'; x.fillRect(0, 0, S, S);
    const sh = x.createLinearGradient(0, 0, 0, S);
    sh.addColorStop(0, 'rgba(8,10,26,0)'); sh.addColorStop(0.45, 'rgba(8,10,26,0.38)'); sh.addColorStop(1, 'rgba(8,10,26,0.05)');
    x.fillStyle = sh; x.fillRect(0, 0, S, S);
  } else {
    const g = x.createLinearGradient(0, 0, 0, S); g.addColorStop(0, '#1b1a40'); g.addColorStop(1, '#0a0a14');
    x.fillStyle = g; x.fillRect(0, 0, S, S);
  }
  const v = x.createRadialGradient(S/2, S/2, S*0.25, S/2, S/2, S*0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.55)');
  x.fillStyle = v; x.fillRect(0, 0, S, S);
  x.strokeStyle = 'rgba(200,160,90,0.85)'; x.lineWidth = 2; x.strokeRect(46, 46, S - 92, S - 92);

  const serif = 'Georgia, "DejaVu Serif", "Times New Roman", serif';
  const sans = '"Helvetica Neue", Arial, "DejaVu Sans", sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'alphabetic';
  x.shadowColor = 'rgba(0,0,0,0.6)'; x.shadowBlur = 12;
  x.fillStyle = '#e6c27a'; x.font = '500 30px ' + sans;
  const kick = (t.cardKicker || '').toUpperCase().split('').join(String.fromCharCode(8202));
  x.fillText(kick, S/2, 140);

  // Text lives between the kicker and the logo row, so the two never touch.
  const verse = t.cardVerse || '', maxW = S - 220, TOP = 185, ROOM = 545;
  x.font = 'italic 32px ' + serif; const tail = wrap(x, t.line || '', S - 260);
  let size = 64, lines, lh, block;
  for (; size >= 32; size -= 2){
    x.font = size + 'px ' + serif; lines = wrap(x, verse, maxW); lh = size * 1.28;
    block = lines.length * lh + 56 + 50 + tail.length * 44;
    if (block <= ROOM) break;
  }
  let y = TOP + Math.max(0, (ROOM - block) / 2) + size * 0.9;
  x.fillStyle = '#f4ede0'; x.font = size + 'px ' + serif;
  lines.forEach(l => { x.fillText(l, S/2, y); y += lh; });
  x.fillStyle = '#e6c27a'; x.font = '30px ' + sans; x.fillText(t.cardRef || '', S/2, y + 8);
  y += 46;
  x.shadowBlur = 0; x.fillRect(S/2 - 90, y, 180, 2); x.shadowBlur = 12;
  y += 52;
  x.fillStyle = '#f4ede0'; x.font = 'italic 32px ' + serif;
  tail.forEach(l => { x.fillText(l, S/2, y); y += 44; });

  x.shadowBlur = 0;
  if (logo){ const lw = 200, lh2 = logo.height * lw / logo.width; x.drawImage(logo, 84, S - 84 - lh2, lw, lh2); }
  x.fillStyle = '#e6c27a'; x.font = '26px ' + sans; x.textAlign = 'right';
  x.fillText('app.kingdom-life-ministry.com', S - 86, S - 96);
  return new Promise(res => c.toBlob(res, 'image/png'));
}
window.KLYearCard = makeCard;

/* ── the screen ───────────────────────────────────────────────────────── */
let VIEW = null;   // the month the board is showing, when it isn't this one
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
    btn.onclick = async () => { const q = prefs(); q.plan = pl.id; savePrefs(q); await load(); renderYear(); schedule(); widgetPlan(); };
    seg.append(btn);
  });
  host.append(seg);

  // The board opens on this month; ‹ and › step to any month, across the
  // turn of the year, so people can read back or look ahead.
  let vgy = VIEW ? VIEW.gy : b.gy, vm = VIEW ? VIEW.m : b.m;
  let vyr = yearOf(vgy);
  if (!vyr || !vyr.months[vm - 1]){ VIEW = null; vgy = b.gy; vm = b.m; vyr = yearOf(vgy); }
  const isNow = vgy === b.gy && vm === b.m;
  const step = dir => {
    let gy = vgy, m = vm + dir;
    if (m < 1){ const py = yearOf(gy - 1); if (!py) return null; gy--; m = py.months.length; }
    else if (m > vyr.months.length){ if (!yearOf(gy + 1)) return null; gy++; m = 1; }
    return {gy, m};
  };
  const nav = mk('div', 'year-nav');
  const prev = mk('button', 'go', '‹'), next = mk('button', 'go', '›');
  prev.setAttribute('aria-label', 'Previous month'); next.setAttribute('aria-label', 'Next month');
  const pv = step(-1), nx = step(1);
  prev.disabled = !pv; next.disabled = !nx;
  prev.onclick = () => { VIEW = pv; renderYear(); };
  next.onclick = () => { VIEW = nx; renderYear(); };
  const title = mk('h3', 'rule', isNow ? 'This month' : 'Month ' + vm + (vm === 1 ? ' (Aviv)' : ''));
  nav.append(prev, title, next);
  host.append(nav);
  if (!isNow) host.append(mk('p', 'hint year-starts', 'Starts ' + dateWords(vyr.months[vm - 1]) + (vyr.months[vm - 1] > today ? ' (predicted)' : '')));
  if (!isNow){
    const back = mk('button', 'go', 'Back to this month');
    back.onclick = () => { VIEW = null; renderYear(); };
    const r2 = mk('div', 'topic-tools'); r2.append(back); host.append(r2);
  }
  const grid = mk('div', 'dev-grid');
  const vstart = vyr.months[vm - 1], vlen = (vyr.months[vm] || vyr.end) - vstart;
  for (let d = 1; d <= vlen; d++){
    const n = vstart + d - 1;
    const rec = K().devRec(p.plan + '-' + vgy + '-' + pad(vm) + '-' + pad(d), 'year');
    const sq = mk('button', 'dev-sq' + (rec.done ? ' done' : '') + (n === today ? ' today' : '') + (vyr.feasts[n] ? ' feast' : ''), String(d));
    sq.setAttribute('aria-label', 'Month ' + vm + ', day ' + d + (vyr.feasts[n] ? ', a feast day' : '') + (rec.done ? ', completed' : ''));
    sq.onclick = () => openDay(n);
    grid.append(sq);
  }
  host.append(grid);
  host.append(mk('p', 'hint', 'Tap any day. Squares fill as you mark days done, in any order, and nothing resets.'));

  host.append(mk('h3', 'rule', 'Daily reminder'));
  host.append(reminderPanel());

  if (widgets()){
    host.append(mk('h3', 'rule', 'Home screen widgets'));
    host.append(widgetPanel());
  }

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

/* ── home screen widgets (Android app only) ───────────────────────────────
   The widgets themselves are native, in app/native-android. They read
   widget/PLAN.json, which pipeline/build_widget_feed.js writes on every push.
   Here the app only tells them which plan to follow, offers to place one, and
   opens the day someone tapped. An older APK has no KLWidgets, so all of this
   stays out of sight there and in a browser. */
function widgets(){
  const C = window.Capacitor;
  if (!C || !C.isNativePlatform || !C.isNativePlatform()) return null;
  return (C.Plugins && C.Plugins.KLWidgets) || null;
}
function widgetPlan(){
  const w = widgets();
  if (w) Promise.resolve(w.setPlan({plan: prefs().plan})).catch(() => {});
}
async function widgetTap(){
  const w = widgets();
  if (!w) return;
  try {
    const {id} = await w.takeOpen();
    if (!id) return;
    await appReady();
    if (!await openFromId(id)){ renderYear(); K().go('year'); }
  } catch(e){ console.warn('widget tap', e); }
}
function widgetPanel(){
  const wrap = mk('div', 'year-remind');
  wrap.append(mk('p', 'hint', 'Put today\'s verse or devotional on your home screen. They follow the plan you picked above and change every day. Press and hold a widget to resize it or change its look.'));
  const row = mk('div', 'topic-tools');
  [['verse', 'Add verse widget'], ['devotional', 'Add devotional widget']].forEach(([kind, label]) => {
    const btn = mk('button', 'go', label);
    btn.onclick = async () => {
      let ok = false;
      try { ok = (await widgets().pin({kind})).ok; } catch(e){}
      if (!ok) say('Press and hold your home screen, tap Widgets, then Kingdom Life Study');
    };
    row.append(btn);
  });
  // Text size, background, see-through and font. Older APKs don't have the screen.
  if (typeof widgets().customize === 'function'){
    const look = mk('button', 'go', 'Change widget look');
    look.onclick = () => Promise.resolve(widgets().customize()).catch(() => {});
    row.append(look);
  }
  wrap.append(row);
  return wrap;
}
async function appReady(){
  for (let i = 0; i < 40 && !(K().State && K().State.view); i++)
    await new Promise(r => setTimeout(r, 250));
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
    const soon = a.status === 'soon';
    const url = a.status === 'live' ? a.play : a.status === 'testing' ? (a.tester || a.play) : a.web;
    if (!url && !soon) return;
    const btn = mk('button', 'hub-btn');
    const icon = mk('span', 'hub-icon', a.icon || '📱'); icon.setAttribute('aria-hidden', 'true');
    const text = mk('span', 'hub-text');
    const note = a.status === 'testing' ? ' · Testing now: tap to join as a tester'
               : a.status === 'live' ? ' · Get it on Google Play'
               : soon ? ' · Coming soon to Google Play' : '';
    text.append(mk('b', null, a.name), mk('i', null, (a.sub || '') + note));
    const goArrow = mk('span', 'hub-go', soon ? '' : '↗'); goArrow.setAttribute('aria-hidden', 'true');
    btn.append(icon, text, goArrow);
    if (soon) btn.classList.add('app-soon');
    btn.onclick = () => soon ? say('Coming soon to Google Play. Check back here.')
                             : (K().openLink ? K().openLink(url) : window.open(url, '_blank'));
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
  widgetPlan();
  widgetTap();
  const kw = widgets();
  if (kw && kw.addListener) kw.addListener('open', widgetTap);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(); });
  // A shared day or a tapped reminder: wait for the app to finish starting,
  // then open the day over whatever screen it landed on.
  const h = BOOT_HASH.replace(/^#topic\//, '');
  if (/^yr-/.test(h)){
    await appReady();
    openFromId(h);
  }
}

window.renderYear = renderYear;
window.renderApps = renderApps;
window.YearDevotional = {bdate, dayNum, openDay, schedule, resolve, load, yearOf, topicId};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(start, 300));
else setTimeout(start, 300);
})();
