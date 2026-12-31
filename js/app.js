import { addDays, compute, daysBetween, localISO, parseNumber, trendSeries } from './calc.js';
import * as db from './db.js';
import { drawWeightChart } from './chart.js';
import { ZipWriter, readZip } from './zip.js';

const app = document.getElementById('app');
const tabs = document.getElementById('tabs');
const toastBox = document.getElementById('toast');

let settings = null; // { profile, plan, lastBackup }
let days = new Map(); // date -> { date, weight?, workout?, photo?, base, burn }
let view = 'day';
let shown = localISO(); // the day on screen
let today = localISO();
let range = 90;
let installEvent = null;
let backup = null; // { parts, index, file } while a backup is being saved
let skippedInstall = false;

// ---------- small helpers ----------

const kg = (n) => n.toFixed(1);
const kcal = (n) => Math.round(n).toLocaleString('en-US');
const dateText = (iso, options) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', options);
const longDate = (iso) => dateText(iso, { day: 'numeric', month: 'long', year: 'numeric' });
const allDays = () => [...days.values()];
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

let toastTimer;
function toast(message) {
  toastBox.textContent = message;
  toastBox.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('show'), 3500);
}

function explain(error) {
  console.error(error);
  if (error.name === 'QuotaExceededError') toast('Your phone is out of storage, so this was not saved.');
  else if (error.name === 'UnknownError') toast('Not saved. Close the app fully, open it again and retry.');
  else toast(`That didn't work: ${error.message}`);
}

// Object URLs for photos on screen, released when the screen changes.
let urls = [];
const objectURL = (bytes, type) => {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  urls.push(url);
  return url;
};

const resultFor = (date) => compute(settings.profile, settings.plan, allDays(), date);
const eatOn = (day) => day.base + (day.workout ? day.burn : 0);

// ---------- saving ----------

// Keeps the target a day was given. Past days are never rewritten, only today
// follows new numbers.
function withTarget(day, { profile, plan } = settings) {
  if (day.base && day.date !== today) return day;
  const others = allDays().filter((d) => d.date !== day.date);
  const result = compute(profile, plan, [...others, day], day.date);
  return { ...day, base: result.base, burn: result.workout };
}

async function changeDay(date, change) {
  const next = { date, ...days.get(date), ...change };
  for (const key of ['weight', 'workout', 'photo']) if (!next[key]) delete next[key];
  // Correcting the very first weigh-in corrects the starting point too.
  let nextSettings = settings;
  if (next.weight && date === settings.plan.startDate && !lastWeighIn(date)) {
    nextSettings = { ...settings, plan: { ...settings.plan, startWeight: next.weight } };
  }
  const day = withTarget(next, nextSettings);
  await db.saveSettingsAndDay(nextSettings, day);
  settings = nextSettings;
  days.set(date, day);
  // Filling in an older weight can shift today's number.
  if (date !== today && days.has(today)) {
    const now = withTarget(days.get(today));
    await db.saveDay(now);
    days.set(today, now);
  }
}

async function changeSettings(next) {
  const previous = settings;
  settings = next;
  try {
    const day = days.has(today) ? withTarget(days.get(today)) : null;
    await db.saveSettingsAndDay(settings, day);
    if (day) days.set(today, day);
  } catch (error) {
    settings = previous;
    throw error;
  }
}

function lastWeighIn(before) {
  return allDays()
    .filter((d) => d.weight && d.date < before)
    .reduce((a, d) => (!a || d.date > a.date ? d : a), null);
}

// ---------- day screen ----------

const STATUS = {
  on: { tone: 'good', title: 'On track' },
  ahead: { tone: 'ahead', title: 'Ahead of plan' },
  slightly: { tone: 'warn', title: 'Slightly behind' },
  behind: { tone: 'bad', title: 'Behind plan' },
  reached: { tone: 'good', title: 'Goal reached' },
  ended: { tone: 'past', title: 'Goal date has passed' },
};

function statusTitle(r) {
  if (r.limited) return { tone: 'warn', title: 'Goal date is too soon' };
  if (r.hold && (r.status === 'slightly' || r.status === 'behind')) return { tone: STATUS[r.status].tone, title: 'Drifting off your goal' };
  return STATUS[r.status];
}

function statusText(r) {
  const { startDate, startWeight, goalWeight, goalDate } = settings.plan;
  const difference = kg(Math.abs(r.trend - r.planned));
  if (r.limited) {
    return r.realisticDate
      ? `${longDate(goalDate)} is too soon to do this safely, so calories stop at a sensible limit. Expect about ${longDate(r.realisticDate)}.`
      : 'This goal needs fewer calories than is sensible, so they stop at a safe minimum.';
  }
  if (r.hold && r.status !== 'ended') {
    return r.status === 'on'
      ? `Your average is ${kg(r.trend)} kg, right around your goal of ${kg(goalWeight)} kg.`
      : `Your average is ${kg(r.trend)} kg, ${difference} kg ${r.trend > goalWeight ? 'over' : 'under'} your goal. These calories bring you back slowly.`;
  }
  if (r.status === 'on' && startDate === today) {
    const perWeek = (Math.abs(startWeight - goalWeight) / Math.max(1, r.daysLeft)) * 7;
    return `Day one. You need to ${goalWeight < startWeight ? 'lose' : 'gain'} about ${perWeek.toFixed(2)} kg a week to get there.`;
  }
  switch (r.status) {
    case 'reached':
      return `You're at ${kg(r.trend)} kg on average. This is what keeps you there.`;
    case 'ended':
      return `You ended ${kg(Math.abs(r.trend - goalWeight))} kg from your goal. Set a new date in Settings.`;
    case 'on':
      return `Your average is ${kg(r.trend)} kg. The plan for today is ${kg(r.planned)} kg.`;
    case 'ahead':
      return `You're ${difference} kg ahead of today's plan, so you can eat a bit ${goalWeight < startWeight ? 'more' : 'less'}.`;
    default:
      return `You're ${difference} kg behind today's plan. Your calories already make up for it.`;
  }
}

// The bar from start weight to goal weight, with today's plan marked on it.
function progressBar(r) {
  const { startWeight, goalWeight } = settings.plan;
  if (r.hold) return '';
  const at = (weight) => Math.min(100, Math.max(0, ((weight - startWeight) / (goalWeight - startWeight)) * 100));
  return `<div class="bar" role="img" aria-label="Started at ${kg(startWeight)}, now ${kg(r.trend)}, goal ${kg(goalWeight)} kilograms">
      <div class="rail"><i class="done" style="width:${at(r.trend)}%"></i>
      <i class="plan-tick" style="left:${at(r.planned)}%"></i><i class="plate" style="left:${at(r.trend)}%"></i></div>
      <div class="ends"><span>${kg(startWeight)} start</span><span>${
        r.daysLeft >= 0 ? `${plural(r.daysLeft, 'day')} left` : ''
      }</span><span>${kg(goalWeight)} goal</span></div>
    </div>`;
}

function hero(day) {
  const isToday = shown === today;
  const date = dateText(shown, { weekday: 'short', day: 'numeric', month: 'short', ...(shown.slice(0, 4) !== today.slice(0, 4) && { year: 'numeric' }) });
  const nav = `<div class="daynav">
      <button id="prev" class="arrow" data-act="prev" aria-label="Previous day">‹</button>
      <h1>${isToday ? 'Today, ' : ''}${date}</h1>
      <button id="next" class="arrow" data-act="next" aria-label="Next day" ${isToday ? 'disabled' : ''}>›</button>
    </div>`;

  if (!isToday) {
    const body = day
      ? `<p class="lead">Calories to eat that day</p><p class="big">${kcal(eatOn(day))}</p>
         <p>${day.workout ? `${kcal(day.base)} + ${kcal(day.burn)} for your workout` : 'No workout'}</p>`
      : `<p class="lead">Nothing logged this day</p><p>You can still fill it in below.</p>`;
    return { tone: 'past', html: `${nav}${body}<button class="link" data-act="today">Back to today</button>` };
  }

  const r = resultFor(today);
  const base = day ? day.base : r.base;
  const burn = day ? day.burn : r.workout;
  const { tone, title } = statusTitle(r);
  return {
    tone,
    html: `${nav}
      <p class="lead">Calories to eat today</p>
      <p class="big">${kcal(base + (day?.workout ? burn : 0))}</p>
      <p>${day?.workout ? `${kcal(base)} + ${kcal(burn)} for your workout` : `A workout adds ${kcal(burn)}`}</p>
      <div class="status"><h2>${title}</h2><p>${statusText(r)}</p></div>
      ${progressBar(r)}`,
  };
}

function backupNudge() {
  if (shown !== today || days.size < 7) return '';
  const first = [...days.keys()].sort()[0];
  if (daysBetween(settings.lastBackup || first, today) < (settings.lastBackup ? 30 : 6)) return '';
  return `<button class="nudge" data-act="go-backup">Your data is only on this phone. <b>Make a backup</b></button>`;
}

async function renderDay() {
  const day = days.get(shown);
  const { tone, html } = hero(day);
  const last = lastWeighIn(shown);
  const photo = day?.photo;
  setTone(tone);
  app.innerHTML = `
    <header class="hero ${tone}">${html}</header>
    <div class="body">
      ${backupNudge()}
      <section class="weigh">
        <label for="weight">${shown === today ? "Today's weight" : 'Weight'}</label>
        <div class="stepper">
          <button id="minus" data-act="minus" aria-label="0.1 kilograms less">−</button>
          <span class="field"><input id="weight" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off"
            maxlength="5" placeholder="${last ? kg(last.weight) : '0.0'}" value="${day?.weight ? kg(day.weight) : ''}"><span>kg</span></span>
          <button id="plus" data-act="plus" aria-label="0.1 kilograms more">+</button>
        </div>
        <p class="hint">${last ? `Last time ${kg(last.weight)} kg, ${dateText(last.date, { day: 'numeric', month: 'short' })}` : ''}</p>
      </section>
      <label class="workout"><input id="workout" type="checkbox" ${day?.workout ? 'checked' : ''}><span class="tick"></span>
        <span>I worked out</span></label>
      <section class="photo">
        ${
          photo
            ? `<button class="frame" data-act="open-photo" aria-label="Open photo full screen"><img id="photo" alt="You on ${longDate(shown)}"></button>
               <div class="photo-row"><span class="hint">${photoInfo(photo)}</span>
               <label class="link file">Replace<input id="file" type="file" accept="image/*"></label>
               <button class="link" data-act="remove-photo">Remove</button></div>`
            : `<label class="add file">Add a photo<span class="hint">Optional</span><input id="file" type="file" accept="image/*"></label>`
        }
      </section>
    </div>`;
  if (photo) await fillPhoto(document.getElementById('photo'), shown);
}

const photoInfo = (p) =>
  [p.width && `${p.width} × ${p.height}`, `${(p.size / 1e6).toFixed(1)} MB`, 'original'].filter(Boolean).join(' · ');

async function fillPhoto(img, date) {
  const stored = await db.getPhoto(date);
  if (!img.isConnected) return;
  if (!stored) return img.parentElement.classList.add('unreadable');
  img.onerror = () => img.parentElement.classList.add('unreadable');
  img.src = objectURL(stored.bytes, stored.type);
}

async function commitWeight(value) {
  const input = document.getElementById('weight');
  const day = days.get(shown);
  if (value === undefined) {
    if (!input.value.trim()) {
      if (!day?.weight) return;
      if (allDays().filter((d) => d.weight).length === 1) {
        toast('Keep at least one weigh-in.');
        return render();
      }
      await changeDay(shown, { weight: undefined });
      return render();
    }
    value = parseNumber(input.value);
  }
  value = Math.round(value * 10) / 10;
  if (!(value >= 30 && value <= 300)) {
    toast('Enter a weight between 30 and 300 kg.');
    input.value = day?.weight ? kg(day.weight) : '';
    return;
  }
  if (value === day?.weight) return void (input.value = kg(value));
  const last = lastWeighIn(shown);
  if (last && daysBetween(last.date, shown) <= 14 && Math.abs(value - last.weight) > 5) {
    if (!confirm(`${kg(value)} kg is ${kg(Math.abs(value - last.weight))} kg away from last time. Is that right?`)) return render();
  }
  await changeDay(shown, { weight: value });
  await render();
  toast('Weight saved');
}

async function step(by) {
  const typed = parseNumber(document.getElementById('weight').value);
  const start = typed || days.get(shown)?.weight || lastWeighIn(shown)?.weight || settings.plan.startWeight;
  await commitWeight(start + by);
}

// ---------- photos ----------

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('unreadable image'));
    img.src = url;
  });
}

async function describePhoto(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const scale = Math.min(1, 320 / Math.min(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const small = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    return { width: img.naturalWidth, height: img.naturalHeight, thumb: small && (await small.arrayBuffer()) };
  } catch {
    return { thumb: null }; // a format this phone can't show; the file is still kept
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function addPhoto(file) {
  if (!file) return;
  const date = shown; // the user may move on while a big photo saves
  if (file.type && !file.type.startsWith('image/')) return toast('Pick an image file.');
  toast('Saving photo…');
  const bytes = await file.arrayBuffer();
  const { width, height, thumb } = await describePhoto(file);
  const type = file.type || 'image/jpeg';
  const photo = { type, size: bytes.byteLength, added: today, ...(width && { width, height }) };
  const day = withTarget({ date, ...days.get(date), photo });
  await db.savePhoto(day, { type, bytes }, thumb);
  days.set(date, day);
  if (view === 'day' && shown === date) await render();
  toast('Photo saved');
}

async function deletePhoto() {
  if (!confirm("Remove this day's photo? It can't be brought back.")) return;
  const { photo, ...day } = days.get(shown);
  await db.removePhoto(day);
  days.set(shown, day);
  await render();
}

function openPhoto() {
  const src = document.getElementById('photo').src;
  if (!src) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'viewer';
  dialog.innerHTML = `<div class="scroll"><img alt="You on ${longDate(shown)}"></div><button aria-label="Close">Close</button>`;
  const img = dialog.querySelector('img');
  img.src = src;
  // Tap to switch between fitting the screen and full size.
  img.onclick = (event) => {
    const box = img.getBoundingClientRect();
    const fx = (event.clientX - box.left) / box.width;
    const fy = (event.clientY - box.top) / box.height;
    if (!dialog.classList.toggle('full')) return;
    const scroll = img.parentElement;
    scroll.scrollLeft = fx * img.offsetWidth - scroll.clientWidth / 2;
    scroll.scrollTop = fy * img.offsetHeight - scroll.clientHeight / 2;
  };
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

// ---------- history screen ----------

function renderHistory() {
  setTone('plain');
  const series = trendSeries(allDays());
  const cutoff = range ? addDays(today, -range + 1) : '';
  const visible = series.filter((p) => p.date >= cutoff);
  const chart =
    visible.length >= 2
      ? `<div class="ranges">${[[30, '30 days'], [90, '90 days'], [0, 'All']]
          .map(([n, label]) => `<button data-range="${n}" aria-pressed="${range === n}">${label}</button>`)
          .join('')}</div>
        <p id="readout" aria-live="polite"></p>
        <div id="chart"></div>
        <ul class="legend"><li class="k-trend">Your average</li><li class="k-dot">Weigh-ins</li><li class="k-plan">Plan</li></ul>`
      : `<p class="hint">${
          series.length >= 2 ? 'No recent weigh-ins to draw.' : 'Your chart starts with the second weigh-in.'
        }</p>${series.length >= 2 && range ? '<div class="ranges"><button data-range="0">Show all</button></div>' : ''}`;

  let month = '';
  const rows = allDays()
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .map((d) => {
      const name = dateText(d.date, { month: 'long', year: 'numeric' });
      const heading = name === month ? '' : `<h2>${name}</h2>`;
      month = name;
      return `${heading}<button class="row" data-day="${d.date}">
        <span class="when">${dateText(d.date, { weekday: 'short', day: 'numeric' })}<small>${kcal(eatOn(d))} kcal${d.workout ? ' · worked out' : ''}</small></span>
        ${d.photo ? `<span class="thumb"><img data-thumb="${d.date}" alt="Has a photo"></span>` : ''}
        <span class="kg">${d.weight ? `${kg(d.weight)} <small>kg</small>` : '<small>not weighed</small>'}</span></button>`;
    })
    .join('');

  app.innerHTML = `<div class="body page"><h1>History</h1>${chart}<div class="rows">${rows}</div></div>`;

  const host = document.getElementById('chart');
  if (host) {
    const readout = document.getElementById('readout');
    drawWeightChart(host, visible, settings.plan, (p) => {
      readout.innerHTML = `<b>${kg(p.weight)} kg</b> on ${dateText(p.date, { day: 'numeric', month: 'short' })}, average ${kg(p.trend)}`;
    });
  }
  const watcher = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        watcher.unobserve(target);
        db.getThumb(target.dataset.thumb)
          .then((t) => {
            if (t && target.isConnected) target.src = objectURL(t.bytes, 'image/jpeg');
          })
          .catch(console.error);
      }
    },
    { rootMargin: '300px' },
  );
  app.querySelectorAll('[data-thumb]').forEach((img) => watcher.observe(img));
}

// ---------- setup and settings ----------

const option = (name, value, label, current) =>
  `<label><input type="radio" name="${name}" value="${value}" ${current === value ? 'checked' : ''} required><span>${label}</span></label>`;

const goalFields = (goalWeight, goalDate) => `
  <label class="line"><span>Goal weight</span><span><input name="goalWeight" type="text" inputmode="decimal" maxlength="5" value="${goalWeight}" required> kg</span></label>
  <label class="line"><span>By</span><input name="goalDate" type="date" value="${goalDate}" min="${addDays(today, 7)}" required></label>`;

const bodyFields = (p = {}) => `
  <label class="line"><span>Height</span><span><input name="height" type="text" inputmode="decimal" maxlength="5" value="${p.heightCm ?? ''}" required> cm</span></label>
  <label class="line"><span>Age</span><input name="age" type="text" inputmode="numeric" maxlength="3" value="${p.birthYear ? Number(today.slice(0, 4)) - p.birthYear : ''}" required></label>
  <fieldset><legend>Sex</legend><div class="choices">${option('sex', 'male', 'Male', p.sex)}${option('sex', 'female', 'Female', p.sex)}</div></fieldset>
  <fieldset><legend>A normal day, without the gym</legend><div class="choices stack">
    ${option('activity', 'sitting', 'Mostly sitting', p.activity)}${option('activity', 'mixed', 'Some walking and standing', p.activity)}${option('activity', 'feet', 'On my feet most of the day', p.activity)}
  </div></fieldset>`;

function readNumber(form, name, lo, hi, label) {
  const value = parseNumber(form.elements[name].value);
  if (!(value >= lo && value <= hi)) {
    form.elements[name].focus();
    throw new RangeError(`${label} should be between ${lo} and ${hi}.`);
  }
  return value;
}

function readGoal(form) {
  const goalWeight = readNumber(form, 'goalWeight', 30, 300, 'Goal weight');
  const goalDate = form.elements.goalDate.value;
  if (!goalDate || goalDate < addDays(today, 7)) throw new RangeError('Pick a goal date at least a week away.');
  return { goalWeight, goalDate };
}

function readProfile(form) {
  return {
    heightCm: readNumber(form, 'height', 120, 230, 'Height'),
    birthYear: Number(today.slice(0, 4)) - Math.round(readNumber(form, 'age', 18, 100, 'Age')),
    sex: form.elements.sex.value,
    activity: form.elements.activity.value,
    since: today,
  };
}

function renderSetup() {
  setTone('plain');
  // On iPhone, Safari and the Home Screen app keep separate data, so install first.
  if (navigator.standalone === false && !skippedInstall) {
    app.innerHTML = `<div class="body page install"><img src="icons/icon-192.png" alt="" width="72" height="72">
      <h1>Put Fitness on your Home Screen</h1>
      <ol><li>Tap the Share button in Safari.</li><li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open Fitness from the new icon.</li></ol>
      <p>Do this first. Data entered in Safari does not carry over to the app, and Safari can delete it if you don't open it for a week.</p>
      <button class="link" data-act="skip-install">Use it in Safari anyway</button></div>`;
    return;
  }
  app.innerHTML = `<div class="body page"><h1>Set your goal</h1>
    <form id="setup" novalidate>
      ${goalFields('', addDays(today, 365))}
      <h2>You today</h2>
      <label class="line"><span>Weight</span><span><input name="weight" type="text" inputmode="decimal" maxlength="5" required> kg</span></label>
      ${bodyFields()}
      <button class="primary">Show my calories</button>
    </form>
    <label class="link file">Restore from a backup<input id="restore" type="file" multiple></label></div>`;
}

function renderSettings() {
  setTone('plain');
  const { profile, plan, lastBackup } = settings;
  const r = resultFor(today);
  app.innerHTML = `<div class="body page"><h1>Settings</h1>
    ${installEvent ? '<button class="primary" data-act="install">Install on this phone</button>' : ''}
    <form id="goal" novalidate><h2>Goal</h2>${goalFields(plan.goalWeight, plan.goalDate)}
      <button class="primary">Save goal</button></form>
    <form id="profile" novalidate><h2>You</h2>${bodyFields(profile)}<button class="primary">Save details</button></form>
    <section id="backup"><h2>Backup</h2>
      <p>Your weights and photos are only on this phone. A backup is a file you can keep in iCloud, Google Drive or on a computer. Keep all of them: each one has every weight, plus the photos added since the one before.</p>
      <p class="hint">${lastBackup ? `Last backup ${longDate(lastBackup)}` : 'No backup yet'}</p>
      ${
        backup
          ? `<button class="primary" data-act="save-backup">Save file ${backup.parts.length > 1 ? `${backup.index + 1} of ${backup.parts.length} ` : ''}(${(backup.file.size / 1e6).toFixed(1)} MB)</button>`
          : lastBackup
            ? `<button class="primary" data-act="backup-new">Back up what's new</button>
               <button class="link" data-act="backup-all">Back up everything again</button>`
            : `<button class="primary" data-act="backup-all">Back up everything</button>`
      }
      <label class="link file">Restore from backups<input id="restore" type="file" multiple></label>
      <p class="hint">To restore, pick all your backup files together.</p></section>
    <section class="how"><h2>How your calories are worked out</h2>
      <p>You burn about <b>${kcal(r.maintenance)} kcal</b> on a day without the gym. ${
        r.learned
          ? 'That number is adjusted to how your weight has really been moving.'
          : 'That is an estimate from your height, weight, age and sex. After about three weeks of weigh-ins the app adjusts it to how your weight really moves.'
      }</p>
      <p>Your goal is ${kg(Math.max(0, r.toGo))} kg away. One kilo of body weight is about 7,700 kcal, spread over the days left.</p>
      <p>A gym session of 12 to 15 moderate sets burns about ${r.workout} kcal on top of a normal day at your weight.</p>
      <p>Your weight is averaged over the last days, so one salty dinner does not count as falling behind.</p>
      <p class="hint">These are estimates, not medical advice.</p></section></div>`;
}

async function submitSetup(form) {
  const goal = readGoal(form);
  const weight = readNumber(form, 'weight', 30, 300, 'Weight');
  const profile = readProfile(form);
  if (!profile.sex) throw new RangeError('Choose male or female. The calorie formula needs it.');
  if (!profile.activity) throw new RangeError('Choose what a normal day looks like.');
  settings = { profile, plan: { ...goal, startDate: today, startWeight: weight } };
  const day = withTarget({ date: today, weight: Math.round(weight * 10) / 10 });
  try {
    await db.saveSettingsAndDay(settings, day);
  } catch (error) {
    settings = null;
    throw error;
  }
  days.set(today, day);
  navigator.storage?.persist?.();
  go('day');
}

async function submitGoal(form) {
  const goal = readGoal(form);
  const { plan } = settings;
  if (goal.goalWeight === plan.goalWeight && goal.goalDate === plan.goalDate) return toast('Your goal is already set to that.');
  const startWeight = Math.round(resultFor(today).trend * 10) / 10;
  await changeSettings({ ...settings, plan: { ...goal, startDate: today, startWeight } });
  go('day');
  toast('New goal saved');
}

async function submitProfile(form) {
  await changeSettings({ ...settings, profile: readProfile(form) });
  go('day');
  toast('Details saved');
}

// ---------- backup ----------

const EXTENSION = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/heif': 'heif', 'image/webp': 'webp' };
const photoName = (day) => `photos/${day.date}.${EXTENSION[day.photo.type] || 'img'}`;

// Phones choke on one huge file, so photos are split over files of this size.
// Every file also holds all the numbers and can be restored by itself.
const PART_BYTES = 120e6;

async function startBackup(since) {
  const withPhoto = allDays()
    .filter((d) => d.photo && (!since || !d.photo.added || d.photo.added >= since))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const parts = [[]];
  let size = 0;
  for (const day of withPhoto) {
    if (size && size + day.photo.size > PART_BYTES) {
      parts.push([]);
      size = 0;
    }
    parts.at(-1).push(day.date);
    size += day.photo.size;
  }
  backup = { parts, index: 0, file: null, made: new Date().toISOString() };
  await buildBackupFile();
}

async function buildBackupFile() {
  toast('Preparing your backup…');
  const { parts, index, made } = backup;
  const zip = new ZipWriter();
  const data = { app: 'fitness', version: 1, made, settings, days: allDays().sort((a, b) => (a.date < b.date ? -1 : 1)) };
  zip.add('fitness-data.json', new TextEncoder().encode(JSON.stringify(data, null, 2)).buffer);
  for (const date of parts[index]) {
    const stored = await db.getPhoto(date);
    if (stored) zip.add(photoName(days.get(date)), stored.bytes);
  }
  const suffix = parts.length > 1 ? `-${index + 1}of${parts.length}` : '';
  backup.file = new File([zip.finish()], `fitness-backup-${today}${suffix}.zip`, { type: 'application/zip' });
  await render();
  document.getElementById('backup')?.scrollIntoView();
  toast('Ready. Tap Save file.');
}

// A second tap, because phones only open the share sheet straight from one.
async function saveBackup() {
  const { file } = backup;
  let shared = false;
  // iPhone apps on the Home Screen save files through the share sheet. Android
  // refuses to share zip files, so it gets a normal download.
  if ('standalone' in navigator && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      shared = true;
    } catch (error) {
      if (error.name === 'AbortError') return toast('Not saved yet. Tap Save file to try again.');
      console.error(error);
    }
  }
  if (!shared) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  await run(async () => {
    if (!backup) return;
    if (backup.index + 1 < backup.parts.length) {
      backup.index += 1;
      return buildBackupFile();
    }
    backup = null;
    await changeSettings({ ...settings, lastBackup: today });
    await render();
    toast('Backup done');
  });
}

const isDate = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && addDays(text, 0) === text;

function checkBackup(data) {
  const { profile, plan } = data?.settings || {};
  const numbers = [profile?.heightCm, profile?.birthYear, plan?.startWeight, plan?.goalWeight];
  const ok =
    data?.app === 'fitness' &&
    data.version === 1 &&
    numbers.every(Number.isFinite) &&
    ['male', 'female'].includes(profile.sex) &&
    ['sitting', 'mixed', 'feet'].includes(profile.activity) &&
    isDate(plan.startDate) &&
    isDate(plan.goalDate) &&
    Array.isArray(data.days) &&
    data.days.every((d) => isDate(d.date) && Number.isFinite(d.base) && Number.isFinite(d.burn) && (d.weight === undefined || Number.isFinite(d.weight)));
  if (!ok) throw new Error('This is not a backup from this app.');
}

async function restore(list) {
  if (!list.length) return;
  const backups = [];
  for (const file of list) {
    const files = await readZip(file);
    const json = files.get('fitness-data.json');
    if (!json) throw new Error('This is not a backup from this app.');
    const data = JSON.parse(new TextDecoder().decode(await json()));
    checkBackup(data);
    backups.push({ data, files });
  }
  // The newest file has the latest numbers. Photos come from whichever file has them.
  backups.sort((a, b) => (a.data.made < b.data.made ? 1 : -1));
  const { data } = backups[0];
  if (days.size && !confirm(`Replace everything in the app with this backup (${plural(data.days.length, 'day')})?`)) return;

  toast('Restoring…');
  const reader = (day) => day.photo && backups.map(({ files }) => files.get(photoName(day))).find(Boolean);
  // Read and check every photo before changing anything on the phone.
  for (const day of data.days) await reader(day)?.();

  const restored = [];
  let missing = 0;
  for (const day of data.days) {
    const { photo, ...rest } = day;
    const read = reader(day);
    if (read) {
      const bytes = await read();
      const { thumb } = await describePhoto(new Blob([bytes], { type: photo.type }));
      await db.putPhotoOnly({ date: day.date, type: photo.type, bytes }, thumb);
      restored.push(day);
    } else if (photo && (await db.hasPhoto(day.date))) {
      restored.push({ ...rest, photo: days.get(day.date)?.photo ?? photo });
    } else {
      if (photo) missing += 1;
      restored.push(rest);
    }
  }
  await db.replaceAll(data.settings, restored);
  navigator.storage?.persist?.();
  await load();
  await go('day');
  toast(
    missing
      ? `Restored ${plural(restored.length, 'day')}. ${plural(missing, 'photo')} not in the files you picked.`
      : `Restored ${plural(restored.length, 'day')}`,
  );
}

// ---------- wiring ----------

const TONES = { good: '#0B6B45', ahead: '#1D55C0', warn: '#8A5200', bad: '#A92A20', past: '#2B323B' };

function setTone(tone) {
  const plain = matchMedia('(prefers-color-scheme: dark)').matches ? '#101317' : '#F1F3F5';
  document.querySelector('meta[name="theme-color"]').content = TONES[tone] || plain;
}

async function render() {
  const focused = document.activeElement?.id;
  const old = urls;
  urls = [];
  tabs.hidden = !settings;
  for (const tab of tabs.children) {
    if (tab.dataset.tab === (view === 'day' && shown !== today ? 'history' : view)) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (!settings) renderSetup();
  else if (view === 'history') renderHistory();
  else if (view === 'settings') renderSettings();
  else await renderDay();
  old.forEach((url) => URL.revokeObjectURL(url));
  if (focused && focused !== 'weight') document.getElementById(focused)?.focus({ preventScroll: true });
}

function go(next, date = today) {
  view = next;
  shown = date;
  if (next !== 'settings') backup = null;
  scrollTo(0, 0);
  return render();
}

const ACTIONS = {
  prev: () => go('day', addDays(shown, -1)),
  next: () => shown < today && go('day', addDays(shown, 1)),
  today: () => go('day'),
  minus: () => step(-0.1),
  plus: () => step(0.1),
  'open-photo': openPhoto,
  'remove-photo': deletePhoto,
  'go-backup': async () => {
    await go('settings');
    document.getElementById('backup').scrollIntoView();
  },
  'backup-all': () => startBackup(''),
  'backup-new': () => startBackup(settings.lastBackup),
  'save-backup': saveBackup,
  'skip-install': () => {
    skippedInstall = true;
    return render();
  },
  install: async () => {
    const event = installEvent;
    installEvent = null;
    await event.prompt();
    return render();
  },
};

// One job at a time, so quick taps can't overwrite each other's changes.
let queue = Promise.resolve();
const run = (job) =>
  (queue = queue.then(job).catch((error) => {
    if (error instanceof RangeError) return toast(error.message);
    explain(error);
    if (settings) return render().catch(console.error); // show what is really stored
  }));

document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button || button.closest('dialog')) return;
  const { act, tab, day, range: days_ } = button.dataset;
  // Sharing must start inside the tap itself, not after the queue.
  if (act === 'save-backup') return void saveBackup().catch(explain);
  if (act) run(ACTIONS[act]);
  else if (tab) run(() => go(tab));
  else if (day) run(() => go('day', day));
  else if (days_) {
    run(() => {
      range = Number(days_);
      return render();
    });
  }
});

document.addEventListener('change', (event) => {
  const { target } = event;
  if (target.id === 'weight') run(() => commitWeight());
  if (target.id === 'workout') {
    const { checked } = target;
    run(async () => {
      await changeDay(shown, { workout: checked });
      await render();
    });
  }
  if (target.id === 'file') run(() => addPhoto(target.files[0]));
  if (target.id === 'restore') {
    run(async () => {
      const files = [...target.files];
      target.value = '';
      await restore(files);
    });
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target.id === 'weight') event.target.blur();
});

document.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  run(() => ({ setup: submitSetup, goal: submitGoal, profile: submitProfile })[form.id](form));
});

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installEvent = event;
  if (view === 'settings') run(render);
});

let resizeTimer;
let lastWidth = innerWidth;
window.addEventListener('resize', () => {
  if (innerWidth === lastWidth) return; // the keyboard only changes height
  lastWidth = innerWidth;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => view === 'history' && run(render), 150);
});

// Leaving the app with a weight typed but not confirmed still saves it, unless
// it looks like a typo or half a number.
function saveTypedWeight() {
  const input = document.getElementById('weight');
  if (!input || document.activeElement !== input) return;
  const value = parseNumber(input.value);
  const last = lastWeighIn(shown)?.weight ?? settings.plan.startWeight;
  if (Math.abs(value - last) <= 5) run(() => commitWeight(value));
}

// The app can stay open past midnight. Move on to the new day.
function checkDate() {
  if (localISO() === today) return;
  run(() => {
    if (localISO() === today) return;
    const wasToday = shown === today;
    today = localISO();
    if (settings && view === 'day' && wasToday) return go('day');
    if (view === 'history') return render();
  });
}
document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? checkDate() : saveTypedWeight()));
setInterval(checkDate, 15000);

async function load() {
  settings = (await db.getSettings()) || null;
  days = new Map((await db.getDays()).map((d) => [d.date, d]));
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);

run(async () => {
  try {
    await load();
  } catch (error) {
    app.innerHTML = `<div class="body page"><h1>Can't open your data</h1><p>${escape(error.message)}</p>
      <p>If this is a private browsing window, open the app in a normal one. Otherwise close it fully and open it again.</p></div>`;
    throw error;
  }
  if (settings) navigator.storage?.persist?.();
  await render();
});
