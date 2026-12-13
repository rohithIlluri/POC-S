// Optional barcode lookup on Open Food Facts (open database, no account).
// Off by default. Only the barcode digits are sent; the result is saved as a
// custom food so the same product works offline afterwards.

export const OFF_ORIGIN = 'https://world.openfoodfacts.org';

export function isBarcode(code) {
  return /^\d{8,14}$/.test(String(code || ''));
}

export async function lookupBarcode(code, fetchImpl = globalThis.fetch) {
  if (!isBarcode(code)) throw new Error('Not a barcode');
  const url = `${OFF_ORIGIN}/api/v2/product/${code}.json?fields=product_name,brands,nutriments,serving_quantity,quantity`;
  const res = await fetchImpl(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!res.ok) throw new Error(`Lookup failed (${res.status})`);
  return productToFood(await res.json(), code);
}

/** Convert an Open Food Facts response into a food, or null if it lacks per-100 g data. */
export function productToFood(json, code) {
  const p = json && json.status !== 0 && json.product;
  if (!p) return null;
  const n = p.nutriments || {};
  const val = (k) => { const v = Number(n[k]); return Number.isFinite(v) && v >= 0 ? v : null; };
  let kcal = val('energy-kcal_100g');
  if (kcal === null && val('energy_100g') !== null) kcal = val('energy_100g') / 4.184; // kJ → kcal
  const prot = val('proteins_100g'), carb = val('carbohydrates_100g'), fat = val('fat_100g');
  if (kcal === null || prot === null || carb === null || fat === null) return null;
  const r1 = (x) => Math.round(x * 10) / 10;
  const name = [p.brands && String(p.brands).split(',')[0].trim(), p.product_name].filter(Boolean).join(' ').trim() || `Product ${code}`;
  const serving = Number(p.serving_quantity);
  const portions = Number.isFinite(serving) && serving > 0 ? { serving: r1(serving) } : { serving: 100 };
  return {
    id: `bc-${code}`, name: name.slice(0, 80), barcode: String(code),
    kcal: r1(kcal), p: r1(prot), c: r1(carb), f: r1(fat),
    portions, def: 'serving', aliases: [], custom: true,
  };
}
