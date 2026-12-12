// Daily targets from Mifflin–St Jeor. Inputs metric.

export const ACTIVITY = [
  { id: 'sedentary', label: 'Sedentary — desk, little exercise', factor: 1.2 },
  { id: 'light', label: 'Light — exercise 1–3 days/week', factor: 1.375 },
  { id: 'moderate', label: 'Moderate — exercise 3–5 days/week', factor: 1.55 },
  { id: 'active', label: 'Active — exercise 6–7 days/week', factor: 1.725 },
  { id: 'athlete', label: 'Very active — physical job + training', factor: 1.9 },
];

// kcal/day offset. 7700 kcal ≈ 1 kg of body fat.
export const GOALS = [
  { id: 'lose', label: 'Lose 0.5 kg / week', delta: -550 },
  { id: 'lose-slow', label: 'Lose 0.25 kg / week', delta: -275 },
  { id: 'maintain', label: 'Maintain', delta: 0 },
  { id: 'gain', label: 'Gain 0.25 kg / week', delta: 275 },
];

export function bmr({ sex, kg, cm, age }) {
  return 10 * kg + 6.25 * cm - 5 * age + (sex === 'male' ? 5 : -161);
}

/** Returns {kcal, p, c, f} in kcal and grams, or null if the profile is incomplete. */
export function computeTargets(profile) {
  const { sex, kg, cm, age, activity = 'light', goal = 'maintain' } = profile || {};
  if (!(kg > 0 && cm > 0 && age > 0) || (sex !== 'male' && sex !== 'female')) return null;
  const act = ACTIVITY.find((a) => a.id === activity) || ACTIVITY[1];
  const g = GOALS.find((x) => x.id === goal) || GOALS[2];
  const tdee = bmr({ sex, kg, cm, age }) * act.factor;
  const floor = sex === 'male' ? 1500 : 1200;
  const kcal = Math.round(Math.max(floor, tdee + g.delta) / 10) * 10;
  return splitMacros(kcal, kg, g.delta < 0);
}

/** Protein by body weight, fat 27 % of energy, carbs take the rest. */
export function splitMacros(kcal, kg, cutting = false) {
  const p = Math.round((cutting ? 2.0 : 1.6) * kg);
  const f = Math.round((kcal * 0.27) / 9);
  const c = Math.max(0, Math.round((kcal - p * 4 - f * 9) / 4));
  return { kcal, p, c, f };
}
