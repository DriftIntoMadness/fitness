// The calorie engine. Pure functions, no browser APIs, so it can be tested in Node.
// The reasoning and sources behind each number are in README.md.

export const KCAL_PER_KG = 7700;

// Daily movement outside the gym. Gym sessions are added separately.
export const ACTIVITY = { sitting: 1.3, mixed: 1.45, feet: 1.6 };

// Moderate weight training, 8-15 reps, is 3.5 MET in the 2024 Compendium of
// Physical Activities. 1 MET is what you would burn resting anyway, and it is
// already in the maintenance number, so only the extra 2.5 counts.
// 12-15 sets with normal rests takes about 50 minutes.
const WORKOUT_EXTRA_MET = 2.5;
const WORKOUT_HOURS = 50 / 60;

const MAX_DEFICIT = 1000;
const MAX_SURPLUS = 500;
const HOLD_PULL = 300;
const FLOOR = { male: 1500, female: 1200 };

const TREND_KEEP_PER_DAY = 0.75;

// Learning real maintenance from the scale.
const SETTLE_DAYS = 7; // the first week is mostly water, ignore it
const WINDOW_DAYS = 28;
const AWAY_DAYS = 4; // a longer gap between weigh-ins restarts the learning
const MIN_SPAN_DAYS = 13;
const MIN_WEIGH_INS = 6;
const SCALE_NOISE_KG = 0.8;
const FORMULA_ERROR_KCAL = 250;

// The target eases toward its new value so it never lurches overnight.
const EASE_PER_DAY = 1 / 3;
const MAX_STEP_KCAL = 50;

const DAY_MS = 86400000;
const toUTC = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
export const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / DAY_MS);
export const addDays = (iso, n) => new Date(toUTC(iso) + n * DAY_MS).toISOString().slice(0, 10);
export const localISO = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const round10 = (n) => Math.round(n / 10) * 10;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

// "98,4" and "98.4" both work: many phone keypads only offer a comma.
export function parseNumber(text) {
  const clean = String(text).trim().replace(',', '.');
  return /^\d+(\.\d*)?$/.test(clean) ? Number(clean) : NaN;
}

export function restingBurn({ sex, heightCm, birthYear }, kg, onDate) {
  const age = Number(onDate.slice(0, 4)) - birthYear;
  return 10 * kg + 6.25 * heightCm - 5 * age + (sex === 'male' ? 5 : -161);
}

export const workoutBurn = (kg) => round10(WORKOUT_EXTRA_MET * kg * WORKOUT_HOURS);

// Daily weight jumps around by a kilo or so of water and food. The trend
// smooths that out, and everything else is calculated from it.
export function trendSeries(days) {
  let trend = null;
  let last = null;
  return days
    .filter((d) => d.weight)
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map(({ date, weight }) => {
      const keep = trend === null ? 0 : TREND_KEEP_PER_DAY ** daysBetween(last, date);
      trend = trend === null ? weight : trend * keep + weight * (1 - keep);
      last = date;
      return { date, weight, trend };
    });
}

// Start and goal practically the same: the job is to stay there.
export const isHold = (plan) => Math.abs(plan.startWeight - plan.goalWeight) < 1;

export function plannedWeight(plan, date) {
  if (isHold(plan)) return plan.goalWeight;
  const total = daysBetween(plan.startDate, plan.goalDate);
  const done = total <= 0 ? 1 : clamp(daysBetween(plan.startDate, date) / total, 0, 1);
  return plan.startWeight + (plan.goalWeight - plan.startWeight) * done;
}

// What the scale says maintenance really is: what you were told to eat, plus
// the energy that came off your body. Returns null until there is enough data.
function learnMaintenance(days, asOf) {
  const weighed = days.filter((d) => d.weight && d.date <= asOf).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!weighed.length) return null;
  // Nobody knows what was eaten on a holiday without entries, so only learn
  // from the stretch after it. Until that is long enough, keep what was
  // learned before.
  let start = weighed.length - 1;
  while (start > 0 && daysBetween(weighed[start - 1].date, weighed[start].date) <= AWAY_DAYS) start--;
  const before = () => (start > 0 ? learnMaintenance(days, weighed[start - 1].date) : null);
  const settled = addDays(weighed[start].date, SETTLE_DAYS);
  const windowStart = addDays(asOf, -(WINDOW_DAYS - 1));
  const from = settled > windowStart ? settled : windowStart;

  const points = weighed.filter((d) => d.date >= from).map((d) => [daysBetween(from, d.date), d.weight]);
  const targets = days.filter((d) => d.base && d.date >= from && d.date < asOf).map((d) => d.base);
  if (points.length < MIN_WEIGH_INS || !targets.length) return before();
  const xs = points.map((p) => p[0]);
  if (Math.max(...xs) - Math.min(...xs) < MIN_SPAN_DAYS) return before();

  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
  const mx = mean(xs);
  const my = mean(points.map((p) => p[1]));
  const sxx = points.reduce((a, [x]) => a + (x - mx) ** 2, 0);
  const kgPerDay = points.reduce((a, [x, y]) => a + (x - mx) * (y - my), 0) / sxx;

  // Trust the scale more as the evidence gets stronger, the formula otherwise.
  const error = (SCALE_NOISE_KG * KCAL_PER_KG) ** 2 / sxx;
  const trust = FORMULA_ERROR_KCAL ** 2 / (FORMULA_ERROR_KCAL ** 2 + error);
  return { observed: mean(targets) - kgPerDay * KCAL_PER_KG, trust };
}

// A changed goal or changed details (profile.since) applies at once instead.
function ease(base, profile, plan, days, asOf) {
  const previous = days
    .filter((d) => d.base && d.date < asOf && d.date >= plan.startDate && d.date >= (profile.since || ''))
    .reduce((a, d) => (!a || d.date > a.date ? d : a), null);
  if (!previous) return base;
  const gap = daysBetween(previous.date, asOf);
  if (gap > 7) return base;
  const step = (base - previous.base) * (1 - (1 - EASE_PER_DAY) ** gap);
  return previous.base + clamp(step, -MAX_STEP_KCAL * gap, MAX_STEP_KCAL * gap);
}

export function compute(profile, plan, days, asOf) {
  const series = trendSeries(days.filter((d) => d.date <= asOf));
  const trend = series.length ? series[series.length - 1].trend : plan.startWeight;

  const formula = restingBurn(profile, trend, asOf) * ACTIVITY[profile.activity];
  const learned = learnMaintenance(days, asOf);
  const maintenance = learned
    ? clamp(formula + learned.trust * (learned.observed - formula), formula * 0.75, formula * 1.25)
    : formula;

  const hold = isHold(plan);
  const direction = hold ? 0 : Math.sign(plan.startWeight - plan.goalWeight); // 1 = losing, -1 = gaining
  const toGo = hold ? Math.abs(trend - plan.goalWeight) : (trend - plan.goalWeight) * direction;
  const daysLeft = daysBetween(asOf, plan.goalDate);
  const planned = plannedWeight(plan, asOf);
  const behindBy = direction ? (trend - planned) * direction : Math.abs(trend - planned);

  let status;
  if (direction && toGo <= 0) status = 'reached';
  else if (daysLeft < 0) status = 'ended';
  else if (hold) status = behindBy > 2 ? 'behind' : behindBy > 1 ? 'slightly' : 'on';
  else if (behindBy > 1.5) status = 'behind';
  else if (behindBy > 0.5) status = 'slightly';
  else if (behindBy < -1) status = 'ahead';
  else status = 'on';

  const floor = Math.min(FLOOR[profile.sex], maintenance);
  let base = maintenance;
  let limited = false;
  let realisticDate = null;
  if (hold && status !== 'ended') {
    // A gentle pull back toward the goal over about a month.
    const pull = ((trend - plan.goalWeight) * KCAL_PER_KG) / 30;
    base = Math.max(floor, maintenance - clamp(pull, -HOLD_PULL, HOLD_PULL));
  } else if (direction && status !== 'reached' && status !== 'ended') {
    // Under two weeks out, spreading over 14 days stops one salty dinner from
    // slashing the calories.
    const needed = (toGo * KCAL_PER_KG) / Math.max(daysLeft, 14);
    const most =
      direction > 0
        ? Math.max(0, Math.min(MAX_DEFICIT, 0.01 * trend * KCAL_PER_KG / 7, maintenance - floor))
        : MAX_SURPLUS;
    const change = Math.min(needed, most);
    limited = needed > most + 1;
    if (limited && change > 50) realisticDate = addDays(asOf, Math.ceil((toGo * KCAL_PER_KG) / change));
    base = maintenance - direction * change;
  }

  return {
    base: round10(ease(base, profile, plan, days, asOf)),
    workout: workoutBurn(trend),
    maintenance: round10(maintenance),
    learned: Boolean(learned),
    trend,
    planned,
    behindBy,
    toGo,
    daysLeft,
    status,
    hold,
    limited,
    realisticDate,
  };
}
