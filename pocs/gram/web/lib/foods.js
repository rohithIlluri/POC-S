// Built-in food reference. Values are per 100 g of edible portion, taken from
// USDA FoodData Central (SR Legacy / Foundation) generic entries. Packaged and
// restaurant foods vary — scan the barcode or add a custom food for label-exact
// numbers.
//
// row: [name, kcal, protein, carbs, fat, portions, aliases, extra]
//   portions: grams per named unit; the first key is the default portion.
//   extra.density: g per ml, enables cup/tbsp/ml for that food.
//   extra.alcohol: kcal partly from ethanol (skips the Atwater sanity check).

const ROWS = [
  // ── Eggs, dairy ────────────────────────────────────────────────
  ['Egg', 143, 12.6, 0.7, 9.5, { large: 50, medium: 44, small: 38, piece: 50, jumbo: 63 }, ['eggs', 'whole egg', 'boiled egg', 'hard boiled egg', 'poached egg', 'raw egg']],
  ['Egg, fried', 196, 13.6, 0.8, 14.8, { large: 46, piece: 46 }, ['fried egg', 'sunny side up']],
  ['Egg, scrambled', 149, 10, 1.6, 11, { large: 61, piece: 61, cup: 220 }, ['scrambled eggs', 'scrambled egg']],
  ['Egg white', 52, 10.9, 0.7, 0.2, { large: 33, piece: 33, cup: 243 }, ['egg whites']],
  ['Milk, whole', 61, 3.2, 4.8, 3.3, { cup: 244, glass: 244, tbsp: 15 }, ['milk', 'whole milk'], { density: 1.03 }],
  ['Milk, 2%', 50, 3.3, 4.8, 2.0, { cup: 244, glass: 244, tbsp: 15 }, ['2% milk', 'reduced fat milk', 'semi skimmed milk'], { density: 1.03 }],
  ['Milk, skim', 34, 3.4, 5.0, 0.1, { cup: 245, glass: 245, tbsp: 15 }, ['skim milk', 'nonfat milk', 'skimmed milk'], { density: 1.03 }],
  ['Greek yogurt, nonfat', 59, 10.2, 3.6, 0.4, { container: 170, cup: 245, tbsp: 15 }, ['greek yogurt', 'greek yoghurt', 'nonfat greek yogurt', '0% greek yogurt']],
  ['Greek yogurt, whole', 97, 9.0, 4.0, 5.0, { container: 170, cup: 245, tbsp: 15 }, ['full fat greek yogurt', 'whole milk greek yogurt']],
  ['Yogurt, plain whole', 61, 3.5, 4.7, 3.3, { container: 170, cup: 245, tbsp: 15 }, ['yogurt', 'yoghurt', 'plain yogurt', 'curd']],
  ['Cottage cheese, 2%', 81, 10.5, 4.8, 2.3, { cup: 226, tbsp: 14 }, ['cottage cheese']],
  ['Cheddar cheese', 403, 24.9, 1.3, 33.1, { slice: 28, oz: 28.35, cup: 113, tbsp: 7 }, ['cheddar', 'cheese', 'cheese slice']],
  ['Mozzarella', 300, 22.2, 2.2, 22.4, { slice: 28, oz: 28.35, cup: 112 }, ['mozzarella cheese', 'fresh mozzarella']],
  ['Parmesan', 392, 35.8, 3.2, 25.8, { tbsp: 5, oz: 28.35, cup: 100 }, ['parmesan cheese', 'parmigiano', 'grated parmesan']],
  ['Feta', 264, 14.2, 4.1, 21.3, { oz: 28.35, cup: 150 }, ['feta cheese']],
  ['Cream cheese', 342, 5.9, 4.1, 34.2, { tbsp: 14.5, oz: 28.35 }, ['philadelphia']],
  ['Butter', 717, 0.9, 0.1, 81.1, { tbsp: 14.2, tsp: 4.7, pat: 5 }, ['salted butter', 'unsalted butter']],
  ['Heavy cream', 340, 2.8, 2.8, 36.1, { tbsp: 15, cup: 238 }, ['cream', 'whipping cream', 'double cream'], { density: 0.99 }],
  ['Sour cream', 198, 2.4, 4.6, 19.4, { tbsp: 12, cup: 230 }, []],
  ['Chocolate milk', 83, 3.2, 10.3, 3.4, { cup: 250, glass: 250 }, ['choc milk'], { density: 1.04 }],
  ['Whey protein powder', 400, 80, 8, 6, { scoop: 30, tbsp: 8 }, ['protein powder', 'whey', 'protein scoop']],

  // ── Meat, fish, plant protein ──────────────────────────────────
  ['Chicken breast, cooked', 165, 31.0, 0, 3.6, { piece: 172, breast: 172, oz: 28.35, cup: 140 }, ['chicken', 'chicken breast', 'grilled chicken', 'roast chicken breast', 'baked chicken']],
  ['Chicken breast, raw', 120, 22.5, 0, 2.6, { piece: 200, breast: 200, oz: 28.35 }, ['raw chicken', 'raw chicken breast']],
  ['Chicken thigh, cooked', 179, 24.8, 0, 8.2, { piece: 52, thigh: 52, oz: 28.35 }, ['chicken thigh', 'chicken thighs']],
  ['Ground beef 85%, cooked', 250, 25.9, 0, 15.4, { patty: 85, oz: 28.35, cup: 135 }, ['ground beef', 'minced beef', 'beef mince', 'mince', 'beef patty', 'hamburger patty']],
  ['Ground beef 85%, raw', 215, 18.6, 0, 15.0, { oz: 28.35, lb: 453.6 }, ['raw ground beef', 'raw mince']],
  ['Beef steak, cooked', 217, 26.0, 0, 12.0, { steak: 225, oz: 28.35 }, ['steak', 'sirloin', 'ribeye', 'beef steak', 'beef']],
  ['Pork chop, cooked', 231, 25.7, 0, 13.5, { piece: 145, chop: 145, oz: 28.35 }, ['pork chop', 'pork']],
  ['Bacon, cooked', 541, 37.0, 1.4, 41.8, { slice: 8, strip: 8, rasher: 8 }, ['bacon', 'bacon strips', 'rashers']],
  ['Turkey breast, cooked', 147, 30.1, 0, 2.1, { slice: 28, oz: 28.35 }, ['turkey', 'turkey breast', 'deli turkey']],
  ['Ham', 145, 21.0, 1.5, 5.5, { slice: 28, oz: 28.35 }, ['sliced ham', 'deli ham']],
  ['Salmon, cooked', 206, 22.1, 0, 12.4, { fillet: 154, piece: 154, oz: 28.35 }, ['salmon', 'baked salmon', 'grilled salmon', 'salmon fillet']],
  ['Tuna, canned in water', 116, 25.5, 0, 0.8, { can: 142, oz: 28.35, cup: 154 }, ['tuna', 'canned tuna', 'tinned tuna']],
  ['Cod, cooked', 105, 22.8, 0, 0.9, { fillet: 180, oz: 28.35 }, ['cod', 'white fish', 'fish']],
  ['Shrimp, cooked', 99, 24.0, 0.2, 0.3, { piece: 6, oz: 28.35, cup: 145 }, ['shrimp', 'prawns', 'prawn']],
  ['Tofu, firm', 144, 17.3, 2.8, 8.7, { block: 400, cup: 252, oz: 28.35 }, ['tofu', 'firm tofu']],
  ['Tempeh', 192, 20.3, 7.6, 10.8, { cup: 166, oz: 28.35 }, []],

  // ── Grains, starches ───────────────────────────────────────────
  ['White rice, cooked', 130, 2.7, 28.2, 0.3, { cup: 158, bowl: 237, tbsp: 10 }, ['rice', 'white rice', 'steamed rice', 'basmati rice', 'jasmine rice']],
  ['Brown rice, cooked', 123, 2.7, 25.6, 1.0, { cup: 195, bowl: 290 }, ['brown rice']],
  ['White rice, dry', 365, 7.1, 80.0, 0.7, { cup: 185, tbsp: 12 }, ['uncooked rice', 'raw rice', 'dry rice']],
  ['Pasta, cooked', 158, 5.8, 30.9, 0.9, { cup: 140, bowl: 210 }, ['pasta', 'spaghetti', 'penne', 'noodles', 'macaroni', 'fusilli']],
  ['Pasta, dry', 371, 13.0, 74.7, 1.5, { cup: 91, oz: 28.35 }, ['dry pasta', 'uncooked pasta']],
  ['Rolled oats, dry', 379, 13.2, 67.7, 6.5, { cup: 81, tbsp: 5 }, ['oats', 'rolled oats', 'porridge oats', 'oat flakes']],
  ['Oatmeal, cooked', 71, 2.5, 12.0, 1.5, { cup: 234, bowl: 234 }, ['oatmeal', 'porridge']],
  ['White bread', 266, 7.6, 49.0, 3.3, { slice: 27, piece: 27 }, ['bread', 'toast', 'white toast', 'sandwich bread']],
  ['Whole wheat bread', 252, 12.4, 42.7, 3.5, { slice: 32, piece: 32 }, ['wholemeal bread', 'brown bread', 'wheat bread', 'whole grain bread', 'whole wheat toast', 'brown toast']],
  ['Sourdough bread', 272, 10.8, 51.9, 2.4, { slice: 32, piece: 32 }, ['sourdough', 'sourdough toast', 'french bread', 'baguette']],
  ['Bagel, plain', 250, 10.0, 48.9, 1.5, { piece: 105, bagel: 105 }, ['bagel']],
  ['Croissant', 406, 8.2, 45.8, 21.0, { piece: 57, medium: 57 }, []],
  ['Flour tortilla', 306, 8.2, 50.0, 8.0, { piece: 49, tortilla: 49 }, ['tortilla', 'wrap', 'flour wrap']],
  ['Corn tortilla', 218, 5.7, 44.6, 2.9, { piece: 26, tortilla: 26 }, ['taco shell soft']],
  ['Quinoa, cooked', 120, 4.4, 21.3, 1.9, { cup: 185 }, ['quinoa']],
  ['Couscous, cooked', 112, 3.8, 23.2, 0.2, { cup: 157 }, ['couscous']],
  ['Potato, baked', 93, 2.5, 21.2, 0.1, { medium: 173, small: 138, large: 299, piece: 173 }, ['potato', 'baked potato', 'jacket potato']],
  ['Potato, boiled', 87, 1.9, 20.1, 0.1, { medium: 167, small: 125, cup: 156, piece: 167 }, ['boiled potato', 'boiled potatoes', 'mashed potato']],
  ['Sweet potato, baked', 90, 2.0, 20.7, 0.2, { medium: 114, large: 180, piece: 114 }, ['sweet potato', 'yam']],
  ['French fries', 312, 3.4, 41.4, 14.7, { medium: 117, small: 71, large: 154, serving: 117 }, ['fries', 'chips fries', 'chips']],
  ['Corn flakes', 357, 7.5, 84.0, 0.4, { cup: 28, bowl: 40 }, ['cornflakes', 'cereal']],
  ['Granola', 471, 10.0, 64.0, 20.0, { cup: 120, tbsp: 8 }, ['muesli crunch']],
  ['Pancake', 227, 6.4, 28.3, 9.7, { piece: 38, medium: 38, large: 77 }, ['pancakes']],
  ['Popcorn, air-popped', 387, 12.9, 77.8, 4.5, { cup: 8 }, ['popcorn']],

  // ── Fruit ──────────────────────────────────────────────────────
  ['Apple', 52, 0.3, 13.8, 0.2, { medium: 182, small: 149, large: 223, piece: 182, slice: 15 }, ['apples']],
  ['Banana', 89, 1.1, 22.8, 0.3, { medium: 118, small: 101, large: 136, piece: 118 }, ['bananas']],
  ['Orange', 47, 0.9, 11.8, 0.1, { medium: 131, small: 96, large: 184, piece: 131 }, ['oranges', 'clementine']],
  ['Strawberries', 32, 0.7, 7.7, 0.3, { cup: 152, piece: 12 }, ['strawberry']],
  ['Blueberries', 57, 0.7, 14.5, 0.3, { cup: 148, handful: 30 }, ['blueberry']],
  ['Raspberries', 52, 1.2, 11.9, 0.7, { cup: 123, handful: 30 }, ['raspberry']],
  ['Grapes', 69, 0.7, 18.1, 0.2, { cup: 151, piece: 5 }, ['grape']],
  ['Mango', 60, 0.8, 15.0, 0.4, { piece: 207, cup: 165 }, ['mangos', 'mangoes']],
  ['Pineapple', 50, 0.5, 13.1, 0.1, { cup: 165, slice: 84 }, []],
  ['Watermelon', 30, 0.6, 7.6, 0.2, { cup: 152, slice: 286, wedge: 286 }, []],
  ['Avocado', 160, 2.0, 8.5, 14.7, { piece: 150, medium: 150, small: 120, tbsp: 15 }, ['avocados', 'guacamole']],
  ['Pear', 57, 0.4, 15.2, 0.1, { medium: 178, piece: 178 }, ['pears']],
  ['Peach', 39, 0.9, 9.5, 0.3, { medium: 150, piece: 150 }, ['peaches', 'nectarine']],
  ['Kiwi', 61, 1.1, 14.7, 0.5, { piece: 69 }, ['kiwis', 'kiwifruit']],
  ['Cherries', 63, 1.1, 16.0, 0.2, { cup: 138, piece: 8 }, ['cherry']],
  ['Raisins', 299, 3.1, 79.2, 0.5, { tbsp: 9, cup: 145, box: 43 }, ['raisin', 'sultanas']],
  ['Medjool dates', 277, 1.8, 75.0, 0.2, { piece: 24 }, ['dates', 'date']],

  // ── Vegetables ─────────────────────────────────────────────────
  ['Broccoli', 34, 2.8, 6.6, 0.4, { cup: 91, floret: 11 }, ['broccoli florets', 'raw broccoli']],
  ['Broccoli, cooked', 35, 2.4, 7.2, 0.4, { cup: 156 }, ['steamed broccoli', 'boiled broccoli']],
  ['Spinach', 23, 2.9, 3.6, 0.4, { cup: 30, handful: 30 }, ['baby spinach', 'raw spinach']],
  ['Romaine lettuce', 17, 1.2, 3.3, 0.3, { cup: 47, leaf: 6 }, ['lettuce', 'salad greens', 'mixed greens', 'salad']],
  ['Kale', 35, 2.9, 4.4, 1.5, { cup: 21 }, []],
  ['Tomato', 18, 0.9, 3.9, 0.2, { medium: 123, small: 91, large: 182, piece: 123, slice: 20 }, ['tomatoes']],
  ['Cherry tomatoes', 18, 0.9, 3.9, 0.2, { piece: 17, cup: 149 }, ['cherry tomato', 'grape tomatoes']],
  ['Cucumber', 15, 0.7, 3.6, 0.1, { piece: 301, cup: 104, slice: 7 }, ['cucumbers']],
  ['Carrot', 41, 0.9, 9.6, 0.2, { medium: 61, large: 72, piece: 61, cup: 128 }, ['carrots', 'baby carrots']],
  ['Onion', 40, 1.1, 9.3, 0.1, { medium: 110, small: 70, large: 150, piece: 110, cup: 160 }, ['onions', 'red onion']],
  ['Bell pepper', 31, 1.0, 6.0, 0.3, { medium: 119, piece: 119, cup: 149 }, ['pepper', 'red pepper', 'capsicum', 'bell peppers', 'green pepper']],
  ['Mushrooms', 22, 3.1, 3.3, 0.3, { cup: 70, piece: 18 }, ['mushroom', 'button mushrooms']],
  ['Green beans', 31, 1.8, 7.0, 0.2, { cup: 100 }, ['string beans']],
  ['Sweet corn, cooked', 96, 3.4, 21.0, 1.5, { cup: 145, ear: 90 }, ['corn', 'sweetcorn', 'corn on the cob']],
  ['Green peas, cooked', 84, 5.4, 15.6, 0.2, { cup: 160 }, ['peas']],
  ['Cauliflower', 25, 1.9, 5.0, 0.3, { cup: 107 }, []],
  ['Zucchini', 17, 1.2, 3.1, 0.3, { medium: 196, piece: 196, cup: 124 }, ['courgette']],
  ['Asparagus', 20, 2.2, 3.9, 0.1, { spear: 16, cup: 134 }, []],
  ['Garlic', 149, 6.4, 33.1, 0.5, { clove: 3, tsp: 3 }, []],

  // ── Legumes, nuts, seeds ───────────────────────────────────────
  ['Black beans, cooked', 132, 8.9, 23.7, 0.5, { cup: 172 }, ['black beans', 'beans']],
  ['Chickpeas, cooked', 164, 8.9, 27.4, 2.6, { cup: 164 }, ['chickpeas', 'garbanzo beans', 'chana']],
  ['Lentils, cooked', 116, 9.0, 20.1, 0.4, { cup: 198 }, ['lentils', 'dal', 'daal']],
  ['Kidney beans, cooked', 127, 8.7, 22.8, 0.5, { cup: 177 }, ['kidney beans', 'rajma']],
  ['Edamame', 121, 11.9, 8.9, 5.2, { cup: 155 }, []],
  ['Hummus', 166, 7.9, 14.3, 9.6, { tbsp: 15, cup: 246 }, ['houmous']],
  ['Peanut butter', 588, 25.1, 20.0, 50.4, { tbsp: 16, tsp: 5.3 }, ['pb']],
  ['Almond butter', 614, 21.0, 18.8, 55.5, { tbsp: 16, tsp: 5.3 }, []],
  ['Almonds', 579, 21.2, 21.6, 49.9, { piece: 1.2, oz: 28.35, cup: 143, handful: 28 }, ['almond']],
  ['Peanuts', 567, 25.8, 16.1, 49.2, { piece: 0.6, oz: 28.35, cup: 146, handful: 28 }, ['peanut']],
  ['Walnuts', 654, 15.2, 13.7, 65.2, { piece: 4, oz: 28.35, cup: 117, handful: 28 }, ['walnut']],
  ['Cashews', 553, 18.2, 30.2, 43.9, { piece: 1.6, oz: 28.35, cup: 137, handful: 28 }, ['cashew']],
  ['Mixed nuts', 607, 20.0, 21.0, 54.0, { oz: 28.35, handful: 28, cup: 137 }, ['nuts', 'trail nuts']],
  ['Chia seeds', 486, 16.5, 42.1, 30.7, { tbsp: 12 }, ['chia']],

  // ── Oils, sweeteners, condiments ───────────────────────────────
  ['Olive oil', 884, 0, 0, 100, { tbsp: 13.5, tsp: 4.5 }, ['oil', 'extra virgin olive oil', 'evoo'], { density: 0.91 }],
  ['Vegetable oil', 884, 0, 0, 100, { tbsp: 13.6, tsp: 4.5 }, ['canola oil', 'sunflower oil', 'cooking oil'], { density: 0.92 }],
  ['Coconut oil', 892, 0, 0, 99.1, { tbsp: 13.6, tsp: 4.5 }, []],
  ['Mayonnaise', 680, 1.0, 0.6, 74.9, { tbsp: 13.8, tsp: 4.6 }, ['mayo']],
  ['Ketchup', 101, 1.0, 27.4, 0.1, { tbsp: 17, tsp: 6 }, ['tomato ketchup', 'tomato sauce']],
  ['Honey', 304, 0.3, 82.4, 0, { tbsp: 21, tsp: 7 }, []],
  ['Sugar', 387, 0, 100, 0, { tsp: 4.2, tbsp: 12.5, cube: 4 }, ['white sugar', 'granulated sugar']],
  ['Maple syrup', 260, 0, 67.0, 0.1, { tbsp: 20, tsp: 6.7 }, ['syrup']],
  ['Jam', 278, 0.4, 68.9, 0.1, { tbsp: 20, tsp: 7 }, ['jelly', 'preserves']],
  ['Soy sauce', 53, 8.1, 4.9, 0.6, { tbsp: 16, tsp: 5.3 }, ['soya sauce', 'shoyu']],
  ['Salsa', 36, 1.5, 7.0, 0.2, { tbsp: 16, cup: 259 }, []],
  ['Dark chocolate 70–85%', 598, 7.8, 45.9, 42.6, { square: 10, oz: 28.35, bar: 100 }, ['dark chocolate']],
  ['Milk chocolate', 535, 7.7, 59.4, 29.7, { square: 7, oz: 28.35, bar: 44 }, ['chocolate', 'chocolate bar']],

  // ── Drinks ─────────────────────────────────────────────────────
  ['Coffee, black', 1, 0.1, 0, 0, { cup: 237, mug: 350, shot: 30 }, ['coffee', 'black coffee', 'americano', 'espresso'], { density: 1 }],
  ['Tea, unsweetened', 1, 0, 0.3, 0, { cup: 237, mug: 350 }, ['tea', 'green tea', 'black tea'], { density: 1 }],
  ['Orange juice', 45, 0.7, 10.4, 0.2, { cup: 248, glass: 248 }, ['oj', 'juice'], { density: 1.04 }],
  ['Apple juice', 46, 0.1, 11.3, 0.1, { cup: 248, glass: 248 }, [], { density: 1.04 }],
  ['Cola', 42, 0, 10.6, 0, { can: 368, bottle: 591, glass: 248 }, ['coke', 'soda', 'pepsi', 'soft drink'], { density: 1.04 }],
  ['Beer', 43, 0.5, 3.6, 0, { can: 356, bottle: 356, pint: 473 }, ['lager', 'ale'], { density: 1.01, alcohol: true }],
  ['Red wine', 85, 0.1, 2.6, 0, { glass: 147 }, ['wine', 'white wine'], { density: 0.99, alcohol: true }],
  ['Almond milk, unsweetened', 15, 0.6, 0.6, 1.1, { cup: 240, glass: 240 }, ['almond milk'], { density: 1 }],
  ['Oat milk', 48, 1.0, 6.5, 2.0, { cup: 240, glass: 240 }, ['oatmilk'], { density: 1.03 }],

  // ── Common dishes, snacks ──────────────────────────────────────
  ['Cheese pizza', 266, 11.4, 33.3, 9.7, { slice: 107, piece: 107 }, ['pizza', 'margherita pizza', 'pizza slice']],
  ['Cheeseburger', 263, 13.2, 28.9, 11.4, { piece: 114, burger: 114 }, ['burger', 'hamburger']],
  ['Ice cream, vanilla', 207, 3.5, 23.6, 11.0, { scoop: 66, cup: 132 }, ['ice cream']],
  ['Chocolate chip cookie', 488, 5.4, 64.0, 24.0, { piece: 30, cookie: 30 }, ['cookie', 'cookies', 'biscuit']],
  ['Potato chips', 536, 6.6, 52.9, 34.6, { oz: 28.35, bag: 28.35, handful: 20 }, ['crisps', 'chips bag']],
];

function slug(s) {
  return s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export const FOODS = ROWS.map(([name, kcal, p, c, f, portions, aliases, extra = {}]) => ({
  id: slug(name),
  name, kcal, p, c, f,
  portions,
  def: Object.keys(portions)[0],
  aliases,
  density: extra.density,
  alcohol: !!extra.alcohol,
}));
