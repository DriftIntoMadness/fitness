import test from 'node:test';
import assert from 'node:assert/strict';
import { compute, addDays, daysBetween, parseNumber, restingBurn, workoutBurn, trendSeries, plannedWeight } from '../js/calc.js';

const profile = { sex: 'male', heightCm: 185, birthYear: 1992, activity: 'sitting' };
const plan = { startDate: '2027-01-01', startWeight: 105, goalWeight: 93, goalDate: '2027-12-31' };
const day1 = [{ date: '2027-01-01', weight: 105 }];

function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

// Lives the whole year: eats what the app says (plus `cheat`), with a real
// burn that is `offset` away from what the formula expects.
function simulate({ offset = 0, cheat = 0, skip = 0, seed = 1, noise = 0.6, p = plan, who = profile } = {}) {
  const random = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(random() + 1e-9)) * Math.cos(2 * Math.PI * random());
  const days = [];
  let real = p.startWeight;
  let result;
  const total = daysBetween(p.startDate, p.goalDate);
  for (let i = 0; i <= total; i++) {
    const date = addDays(p.startDate, i);
    const logged = i === 0 || random() >= skip;
    if (logged) days.push({ date, weight: Math.round((real + noise * gauss()) * 10) / 10, workout: i % 2 === 0 });
    result = compute(who, p, days, date);
    if (logged) days[days.length - 1].base = result.base;
    const burn = restingBurn(who, real, date) * 1.3 + offset;
    real -= (burn - result.base - cheat) / 7700;
  }
  return { real, result, days };
}

test('dates survive month, leap and DST boundaries', () => {
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2027-03-27', 2), '2027-03-29');
  assert.equal(daysBetween('2026-12-31', '2027-12-31'), 365);
});

test('numbers parse with comma or dot, junk does not', () => {
  assert.equal(parseNumber('98,4'), 98.4);
  assert.equal(parseNumber(' 98.4 '), 98.4);
  for (const bad of ['', '.', '9 8', '98.4.1', '-5', 'abc']) assert.ok(Number.isNaN(parseNumber(bad)), bad);
});

test('Mifflin-St Jeor matches a hand calculation', () => {
  // 10*105 + 6.25*185 - 5*35 + 5
  assert.equal(restingBurn(profile, 105, '2027-01-01'), 2036.25);
});

test('a moderate gym session is worth about 200 kcal extra', () => {
  assert.equal(workoutBurn(100), 210);
});

test('day one: deficit matches the pace the goal needs', () => {
  const r = compute(profile, plan, day1, '2027-01-01');
  // 12 kg * 7700 / 364 days = 254 kcal under maintenance
  assert.ok(Math.abs(r.maintenance - r.base - 254) <= 10, `${r.maintenance} ${r.base}`);
  assert.equal(r.status, 'on');
  assert.equal(r.limited, false);
});

test('one heavy morning barely moves the target', () => {
  const days = Array.from({ length: 10 }, (_, i) => ({ date: addDays('2027-01-01', i), weight: 105 }));
  const before = compute(profile, plan, days, '2027-01-10');
  days.push({ date: '2027-01-11', weight: 107 });
  const after = compute(profile, plan, days, '2027-01-11');
  assert.ok(Math.abs(after.base - before.base) <= 20);
});

test('status follows the plan line', () => {
  const at = (kg) => compute(profile, plan, [{ date: '2027-07-02', weight: kg }], '2027-07-02').status;
  assert.ok(Math.abs(plannedWeight(plan, '2027-07-02') - 99) < 0.1);
  assert.equal(at(99), 'on');
  assert.equal(at(100), 'slightly');
  assert.equal(at(102), 'behind');
  assert.equal(at(97), 'ahead');
  assert.equal(at(92.9), 'reached');
});

test('falling behind lowers calories, being ahead raises them', () => {
  const need = (kg) => {
    const r = compute(profile, plan, [{ date: '2027-07-02', weight: kg }], '2027-07-02');
    return r.maintenance - r.base;
  };
  assert.ok(need(102) > need(99) && need(99) > need(97));
});

test('an unrealistic goal is capped and given an honest date', () => {
  const rush = { ...plan, goalDate: '2027-02-15' };
  const r = compute(profile, rush, day1, '2027-01-01');
  assert.ok(r.base >= 1500);
  assert.ok(r.maintenance - r.base <= 1010);
  assert.ok(r.limited && r.realisticDate > rush.goalDate);
});

test('never goes under the minimum for a small person', () => {
  const small = { sex: 'female', heightCm: 158, birthYear: 1980, activity: 'sitting' };
  const p = { startDate: '2027-01-01', startWeight: 58, goalWeight: 50, goalDate: '2027-03-01' };
  assert.ok(compute(small, p, [{ date: '2027-01-01', weight: 58 }], '2027-01-01').base >= 1200);
});

test('gaining works too', () => {
  const p = { ...plan, startWeight: 85, goalWeight: 93 };
  const r = compute(profile, p, [{ date: '2027-01-01', weight: 85 }], '2027-01-01');
  assert.ok(r.base > r.maintenance);
  assert.equal(compute(profile, p, [{ date: '2027-07-02', weight: 85 }], '2027-07-02').status, 'behind');
});

test('after the goal or the date, it shows maintenance', () => {
  const reached = compute(profile, plan, [{ date: '2027-10-01', weight: 92.5 }], '2027-10-01');
  assert.equal(reached.base, reached.maintenance);
  const ended = compute(profile, plan, [{ date: '2028-01-02', weight: 95 }], '2028-01-02');
  assert.equal(ended.status, 'ended');
  assert.equal(ended.base, ended.maintenance);
});

test('trend handles gaps and unsorted input', () => {
  const s = trendSeries([{ date: '2027-02-10', weight: 100 }, { date: '2027-01-01', weight: 105 }, { date: '2027-01-02' }]);
  assert.equal(s.length, 2);
  assert.ok(Math.abs(s[1].trend - 100) < 0.01);
});

test('a full year lands on the goal, even when the formula is wrong about you', () => {
  for (const offset of [0, -300, 300]) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { real } = simulate({ offset, seed });
      assert.ok(Math.abs(real - 93) < 1, `offset ${offset} seed ${seed}: ended ${real.toFixed(2)}`);
    }
  }
});

test('still lands when a third of the days are skipped', () => {
  for (const seed of [1, 2, 3]) {
    const { real } = simulate({ offset: -200, skip: 0.33, seed });
    assert.ok(Math.abs(real - 93) < 1.2, `ended ${real.toFixed(2)}`);
  }
});

test('eating 200 over every day gets corrected for', () => {
  const { real } = simulate({ cheat: 200 });
  assert.ok(Math.abs(real - 93) < 1, `ended ${real.toFixed(2)}`);
});

test('the target never lurches overnight, right up to the last day', () => {
  for (const offset of [0, -200, 300]) {
    const { days } = simulate({ offset, seed: 7 });
    const jumps = days.slice(1).map((d, i) => Math.abs(d.base - days[i].base));
    assert.ok(Math.max(...jumps) <= 50, `biggest ${Math.max(...jumps)}`);
    assert.ok(jumps.reduce((a, b) => a + b, 0) / jumps.length < 20);
  }
});

test('changing the goal or your details applies straight away', () => {
  const days = Array.from({ length: 10 }, (_, i) => ({ date: addDays('2027-01-01', i), weight: 105, base: 2300 }));
  const today = '2027-01-10';
  const eased = compute(profile, plan, days, today).base;
  const moved = compute({ ...profile, activity: 'feet', since: today }, plan, days, today).base;
  assert.ok(moved - eased > 300, `${eased} ${moved}`);
});

// Lives normally for 100 days, disappears for two weeks, then comes back.
function holiday({ extra, water, offset, seed }) {
  const random = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(random() + 1e-9)) * Math.cos(2 * Math.PI * random());
  const days = [];
  let real = 105;
  let before;
  const after = [];
  for (let i = 0; i < 160; i++) {
    const date = addDays('2027-01-01', i);
    const away = i >= 100 && i < 114;
    const burn = restingBurn(profile, real, date) * 1.3 + offset;
    if (away) {
      real += extra / 7700;
      continue;
    }
    const wet = i >= 114 ? water * Math.exp(-(i - 114) / 4) : 0;
    const day = { date, weight: Math.round((real + wet + 0.6 * gauss()) * 10) / 10 };
    day.base = compute(profile, plan, [...days, day], date).base;
    days.push(day);
    real -= (burn - day.base) / 7700;
    if (i < 100) before = day.base;
    else after.push(day.base);
  }
  return { before, after };
}

test('two weeks away without entries does not crash the target', () => {
  for (const offset of [0, -250, 250]) {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const { before, after } = holiday({ extra: 900, water: 2, offset, seed });
      const note = `offset ${offset} seed ${seed}: ${before} then ${after[0]}, lowest ${Math.min(...after)}`;
      assert.ok(Math.abs(after[0] - before) < 200, note);
      // A year without any holiday dips by up to 390 too (180 simulated runs).
      assert.ok(Math.min(...after) > before - 400, note);
    }
  }
});

test('holding a weight: small pull back, honest status', () => {
  const p = { startDate: '2028-01-01', startWeight: 92.7, goalWeight: 93, goalDate: '2028-12-31' };
  const at = (kg) => compute(profile, p, [{ date: '2028-03-01', weight: kg }], '2028-03-01');
  assert.equal(at(93.4).status, 'on');
  assert.equal(at(94.5).status, 'slightly');
  assert.equal(at(101).status, 'behind');
  assert.ok(at(101).maintenance - at(101).base >= 290);
  assert.ok(at(90).base > at(90).maintenance);
});
