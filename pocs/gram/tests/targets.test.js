import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bmr, computeTargets, splitMacros } from '../web/lib/targets.js';

test('Mifflin–St Jeor reference values', () => {
  assert.equal(bmr({ sex: 'male', kg: 80, cm: 180, age: 30 }), 1780);
  assert.equal(bmr({ sex: 'female', kg: 60, cm: 165, age: 30 }), 1320.25);
});

test('targets combine activity and goal, rounded to 10', () => {
  const t = computeTargets({ sex: 'male', kg: 80, cm: 180, age: 30, activity: 'moderate', goal: 'maintain' });
  assert.equal(t.kcal, 2760);
  assert.equal(t.p, 128);
  // macros reconstruct the energy target within rounding
  assert.ok(Math.abs(t.p * 4 + t.c * 4 + t.f * 9 - t.kcal) < 10);
});

test('deficit never drops below the floor', () => {
  const t = computeTargets({ sex: 'female', kg: 45, cm: 150, age: 70, activity: 'sedentary', goal: 'lose' });
  assert.equal(t.kcal, 1200);
});

test('incomplete profile yields null', () => {
  assert.equal(computeTargets({ sex: 'male', kg: 80 }), null);
  assert.equal(computeTargets(null), null);
});

test('splitMacros never returns negative carbs', () => {
  assert.ok(splitMacros(1200, 150, true).c >= 0);
});
