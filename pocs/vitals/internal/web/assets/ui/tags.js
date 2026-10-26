// What a tag is called on screen, and the small pieces that more than one view uses to show and make tags.
import { h } from "./charts.js";
import { addTag, removeTag } from "./store.js";

export const KINDS = [
  ["caffeine", "Caffeine"], ["nicotine", "Nicotine"], ["alcohol", "Alcohol"], ["stress", "Stress"], ["workout", "Workout"],
  ["meal", "Meal"], ["heat", "Heat"], ["medication", "Medication"], ["illness", "Feeling ill"], ["other", "Other"],
];
export const kindName = (k) => (KINDS.find((x) => x[0] === k) || [k, k])[1];

// A row of buttons, one per kind. onPick(kind) runs when one is pressed.
export function chipRow(onPick) {
  const row = h("div", "chips");
  row.setAttribute("role", "group");
  for (const [k, name] of KINDS) {
    const b = h("button", "chip", name);
    b.type = "button";
    b.dataset.kind = k;
    b.addEventListener("click", () => onPick(k, b));
    row.append(b);
  }
  return row;
}

export { addTag, removeTag };
