# Fitness

A personal phone app. Enter your weight, tick the workout, add a photo if you like, and see how many calories to eat today and whether you are on track for the goal.

It is a web app you add to the Home Screen. It works offline. Weights and photos stay on the phone and are never sent anywhere.

## How the calories are worked out

1. **Your average weight.** Daily weight moves by a kilo or so from water and food, so everything uses a smoothed average that leans on the last few days.
2. **What you burn on a normal day.** Resting burn from the Mifflin-St Jeor formula (height, weight, age, sex), times 1.3 for mostly sitting, 1.45 for some walking and standing, 1.6 for on your feet most of the day.
3. **What the goal needs.** Kilos to go × 7,700 kcal ÷ days left. That comes off the daily burn, or is added if you are gaining.
4. **Workout.** Ticking it adds about 2.1 kcal per kilo of body weight, so about 210 kcal at 100 kg. Moderate weight training is 3.5 MET. One of those is what you burn resting anyway, so 2.5 count, for about 50 minutes (12 to 15 sets with rests).
5. **It learns.** After about three weeks it compares how your weight really moved with what it told you to eat, and corrects the daily burn. If you always eat a bit over, that gets corrected too. The first week is ignored because most of that change is water.

Limits: calories never go under 1,500 (men) or 1,200 (women), the deficit never over 1,000 a day or 1% of body weight a week, and a surplus never over 500. If the goal needs more than that, the app says so and gives a realistic date. The target moves at most 50 kcal a day, unless you change the goal or your details, or were away for over a week. Time away without entries is left out of the learning.

If your start and goal are less than 1 kg apart, the app helps you stay there instead, with at most 300 kcal of correction.

On track means within 0.5 kg of the straight line from start to goal. Up to 1.5 kg is slightly behind, more is behind.

These are estimates, not medical advice.

### Sources

- [2024 Compendium of Physical Activities](https://pacompendium.com/conditioning-exercise): resistance training, 8 to 15 reps, code 02054, 3.5 MET
- [Review of the energy cost of resistance exercise](https://link.springer.com/article/10.1007/s40279-024-02047-8): 3 to 11 kcal a minute in men across a session, rests included. This app's number is about 6 at 100 kg before resting burn is taken off.
- [Frankenfield 2005](https://pure.psu.edu/en/publications/comparison-of-predictive-equations-for-resting-metabolic-rate-in-/): Mifflin-St Jeor is the most reliable resting-burn formula, within 10% for most people

The activity factors, the calorie minimums and the smoothing are my choices based on common practice, not from one study. The learning step is there to correct them.

## Backups

Each backup file has every weight and setting, plus the photos added since the previous backup, untouched. They are normal zip files. Big backups are split into files of about 120 MB. To restore, pick all backup files together.

## Files

- `js/calc.js` the calorie math
- `js/app.js` the screens
- `js/chart.js` the weight chart
- `js/db.js` storage on the phone
- `js/zip.js` backup files
- `sw.js` makes it work offline. **Raise `VERSION` whenever a file changes**, or phones keep the old copy.

`npm test` runs the tests. To try it on the computer: `python -m http.server 8437`, then open http://localhost:8437.
