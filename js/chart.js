import { addDays, daysBetween, plannedWeight } from './calc.js';

const HEIGHT = 230;
const PAD = { top: 14, right: 12, bottom: 26, left: 34 };

const monthDay = (iso) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

function niceTicks(lo, hi) {
  const step = [0.5, 1, 2, 5, 10, 20].find((s) => (hi - lo) / s <= 5) || 50;
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(v);
  return ticks;
}

// Draws daily weigh-ins (dots), the smoothed average (line) and the plan
// (dashed) into `host`, and reports the touched point through `onPick`.
export function drawWeightChart(host, series, plan, onPick) {
  const width = Math.max(260, host.clientWidth);
  const from = series[0].date;
  const last = series[series.length - 1].date;
  const span = Math.max(1, daysBetween(from, last));

  // The plan starts at the first weigh-in under the current goal.
  const planFrom = plan.startDate > from ? plan.startDate : from;
  const planTo = plan.goalDate < last ? plan.goalDate : last;
  const planPoints = planFrom <= planTo ? [planFrom, planTo].map((d) => [d, plannedWeight(plan, d)]) : [];

  const values = [...series.flatMap((p) => [p.weight, p.trend]), ...planPoints.map((p) => p[1])];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const room = Math.max(0.5, (hi - lo) * 0.08);
  lo -= room;
  hi += room;

  const x = (date) => PAD.left + (daysBetween(from, date) / span) * (width - PAD.left - PAD.right);
  const y = (kg) => PAD.top + ((hi - kg) / (hi - lo)) * (HEIGHT - PAD.top - PAD.bottom);
  const path = (points) => points.map(([d, kg], i) => `${i ? 'L' : 'M'}${x(d).toFixed(1)} ${y(kg).toFixed(1)}`).join('');

  const grid = niceTicks(lo, hi)
    .map((v) => `<line class="grid" x1="${PAD.left}" x2="${width - PAD.right}" y1="${y(v)}" y2="${y(v)}"/>
      <text x="${PAD.left - 8}" y="${y(v) + 4}" text-anchor="end">${v % 1 ? v.toFixed(1) : v}</text>`)
    .join('');
  const middle = addDays(from, Math.round(span / 2));
  const dates = [
    [from, 'start'],
    ...(span >= 6 ? [[middle, 'middle']] : []),
    [last, 'end'],
  ]
    .map(([d, anchor]) => `<text x="${x(d)}" y="${HEIGHT - 6}" text-anchor="${anchor}">${monthDay(d)}</text>`)
    .join('');
  const radius = series.length > 120 ? 1.5 : 2.5;

  host.innerHTML = `<svg width="${width}" height="${HEIGHT}" viewBox="0 0 ${width} ${HEIGHT}" tabindex="0" role="img"
      aria-label="Weight from ${monthDay(from)} to ${monthDay(last)}. Use the arrow keys to read each day.">
    ${grid}${dates}
    ${planPoints.length ? `<path class="plan" d="${path(planPoints)}"/>` : ''}
    ${series.map((p) => `<circle class="dot" cx="${x(p.date).toFixed(1)}" cy="${y(p.weight).toFixed(1)}" r="${radius}"/>`).join('')}
    <path class="trend" d="${path(series.map((p) => [p.date, p.trend]))}"/>
    <line class="cross" y1="${PAD.top}" y2="${HEIGHT - PAD.bottom}"/>
    <circle class="end" r="4.5"/>
  </svg>`;

  const svg = host.firstElementChild;
  const cross = svg.querySelector('.cross');
  const end = svg.querySelector('.end');
  let picked;
  const pick = (index) => {
    picked = Math.min(series.length - 1, Math.max(0, index));
    const p = series[picked];
    cross.setAttribute('x1', x(p.date));
    cross.setAttribute('x2', x(p.date));
    end.setAttribute('cx', x(p.date));
    end.setAttribute('cy', y(p.trend));
    onPick(p);
  };
  const nearest = (event) => {
    const at = event.clientX - svg.getBoundingClientRect().left;
    let best = 0;
    series.forEach((p, i) => {
      if (Math.abs(x(p.date) - at) < Math.abs(x(series[best].date) - at)) best = i;
    });
    pick(best);
  };
  svg.addEventListener('pointerdown', nearest);
  svg.addEventListener('pointermove', nearest);
  svg.addEventListener('keydown', (event) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!move) return;
    event.preventDefault();
    pick(picked + move);
  });
  pick(series.length - 1);
}
