import { describe, expect, it } from 'vitest'
import { itemKey } from '../text'
import { classify, dictionaryEntries } from './classify'
import { CONNECTORS, DICTIONARY, FLAVORS, SHELF_WORDS } from './dictionary'
import { SECTION_IDS, type SectionId } from './index'

/** Names as people write them, and where each one goes in the store. */
const CASES: Record<SectionId, string[]> = {
  produce: [
    'aguacate',
    'Aguacates',
    'Plátanos',
    'platano',
    'PLÁTANO',
    'plátano macho',
    'Tomate',
    'tomates saladet',
    'jitomate',
    'tomates cherry',
    'cilantro',
    'Lechuga romana',
    'cebolla morada',
    'ajo',
    'Limones',
    'limón',
    'papas',
    'Papa blanca',
    'zanahorias',
    'chile serrano',
    'Chiles jalapeños',
    'chile poblano',
    'pepino',
    'calabacitas',
    'brócoli',
    'espinacas',
    'apio',
    'champiñones',
    'elotes',
    'nopales',
    'manzana verde',
    'naranjas',
    'fresas',
    'uvas verdes',
    'piña',
    'sandía',
    'ramo de flores',
    'col de bruselas',
    'avocado',
    'Bananas',
    'red onions',
    'garlic',
    'tomatoes',
    'cherry tomatoes',
    'green beans',
    'bell peppers',
    'jalapeño peppers',
    'baby carrots',
    'baby spinach',
    'sweet potatoes',
    'Strawberries',
    'blueberries',
    'limes',
    'celery',
    'spring mix',
    'mushrooms',
    'fresh basil',
    'green onions',
  ],
  dairy: [
    'leche',
    'Leche entera',
    'leche deslactosada',
    'Leche sin lactosa',
    'leche de almendra',
    'leche de avena',
    'leche chocolate',
    'huevos',
    'Huevo',
    'huevos blancos',
    'yogur',
    'yogurt griego',
    'Yoghurt natural',
    'yogurt de fresa',
    'yogurt fresa',
    'queso',
    'Queso Oaxaca',
    'queso panela',
    'queso fresco',
    'queso crema',
    'queso cotija',
    'requesón',
    'mantequilla',
    'margarina',
    'crema',
    'crema ácida',
    'crema para café',
    'milk',
    'whole milk',
    'almond milk',
    'oat milk',
    'chocolate milk',
    'eggs',
    'cheese',
    'shredded cheese',
    'cream cheese',
    'cottage cheese',
    'sour cream',
    'heavy cream',
    'unsalted butter',
    'greek yogurt',
    'strawberry yogurt',
    'half and half',
    'Half & Half',
    'coffee creamer',
    'pepper jack',
  ],
  meat: [
    'pollo',
    'Pechuga de pollo',
    'pechugas de pollo',
    'muslos de pollo',
    'alitas',
    'pollo entero',
    'carne molida',
    'Carne molida de res',
    'carne para asar',
    'bisteces',
    'arrachera',
    'chuletas de cerdo',
    'costillas de cerdo',
    'tocino',
    'jamón',
    'jamón de pavo',
    'salchichas',
    'chorizo',
    'Salmón',
    'filete de pescado',
    'camarones',
    'pavo molido',
    'milanesa de res',
    'hamburguesas',
    'queso de puerco',
    'hot dogs',
    'chicken',
    'chicken breast',
    'chicken thighs',
    'chicken wings',
    'ground beef',
    'ground turkey',
    'steak',
    'pork chops',
    'bacon',
    'turkey bacon',
    'ham',
    'Italian sausage',
    'salmon',
    'shrimp',
  ],
  aisles: [
    'arroz',
    'frijoles negros',
    'café',
    'Café molido',
    'té verde',
    'azúcar',
    'sal',
    'aceite de oliva',
    'pan',
    'pan integral',
    'pan de caja',
    'bolillos',
    'tortillas',
    'tortillas de harina',
    'tortillas de maíz',
    'tortillas maíz',
    'cereal',
    'avena',
    'galletas de chocolate',
    'papel de baño',
    'papel higiénico',
    'detergente',
    'jabón',
    'cloro',
    'servilletas',
    'toallas de papel',
    'bolsas de basura',
    'helado',
    'helado de fresa',
    'hielo',
    'agua mineral',
    'refresco',
    'cerveza',
    'jugo de naranja',
    'jugo naranja',
    'salsa verde',
    'salsa de tomate',
    'mayonesa',
    'catsup',
    'atún',
    'atún en lata',
    'sopa de pollo',
    'caldo de pollo',
    'consomé de pollo',
    'espagueti',
    'harina',
    'crema de cacahuate',
    'Crema de cacahuate crujiente',
    'papas fritas',
    'papas a la francesa',
    'leche condensada',
    'leche evaporada',
    'leche en polvo',
    'media crema',
    'pasta dental',
    'crema dental',
    'champú',
    'pañales',
    'croquetas',
    'pizza congelada',
    'fresas congeladas',
    'chiles en vinagre',
    'mermelada de fresa',
    'miel',
    'canela',
    'pimienta',
    'pan para hot dog',
    'pan para hamburguesa',
    'nueces',
    'pasas',
    'palomitas',
    'Flor de jamaica',
    'bolsa de papas fritas',
    'rice',
    'coffee',
    'orange juice',
    'apple juice',
    'white bread',
    'garlic bread',
    'peanut butter',
    'strawberry ice cream',
    'milk chocolate',
    'potato chips',
    'tortilla chips',
    'tomato sauce',
    'chicken soup',
    'chicken broth',
    'canned corn',
    'frozen peas',
    'black pepper',
    'olive oil',
    'paper towels',
    'toilet paper',
    'dish soap',
    'laundry detergent',
    'trash bags',
    'toothpaste',
    'diapers',
    'dog food',
    'cat litter',
    'sparkling water',
    'beer',
    'hot dog buns',
    'hamburger buns',
    'mac and cheese',
    'condensed milk',
    'coconut milk',
    'cream of mushroom soup',
    'shaving cream',
    'baking powder',
    'garlic powder',
    'bag of chips',
  ],
}

describe('classify', () => {
  describe.each(SECTION_IDS)('to %s', (section) => {
    it.each(CASES[section])('«%s»', (name) => {
      expect(classify(name)).toBe(section)
    })
  })

  it('has a table of real cases worth its name', () => {
    expect(Object.values(CASES).flat().length).toBeGreaterThanOrEqual(120)
  })

  it('sends whatever it does not know to Pasillos', () => {
    expect(classify('cosas para la fiesta')).toBe('aisles')
    expect(classify('Regalo de Ana')).toBe('aisles')
    expect(classify('¡!')).toBe('aisles')
  })

  it('follows what the list learned before anything else', () => {
    const learned = new Map<string, SectionId>([
      [itemKey('Tortillas'), 'dairy'],
      [itemKey('Leche condensada'), 'dairy'],
    ])
    expect(classify('tortillas', learned)).toBe('dairy')
    expect(classify('TORTILLA', learned)).toBe('dairy')
    expect(classify('Leches condensadas', learned)).toBe('dairy')
    // Only that name: another one still goes by the dictionary.
    expect(classify('tortillas de harina', learned)).toBe('aisles')
  })
})

describe('the dictionary', () => {
  const all = SECTION_IDS.flatMap((section) =>
    dictionaryEntries(DICTIONARY[section]).map((entry) => ({
      entry,
      section,
      key: itemKey(entry),
    })),
  )
  const words = all.filter((word) => !word.key.includes(' '))

  it('knows at least 300 words, from every section', () => {
    expect(words.length).toBeGreaterThanOrEqual(300)
    for (const section of SECTION_IDS) {
      expect(words.filter((word) => word.section === section).length).toBeGreaterThan(30)
    }
  })

  it('puts each word and phrase in one section only', () => {
    const seen = new Map<string, string>()
    const repeated: string[] = []
    for (const { entry, key } of all) {
      const before = seen.get(key)
      if (before) repeated.push(`${before} / ${entry}`)
      seen.set(key, entry)
    }
    expect(repeated).toEqual([])
  })

  it('knows every flavor, and keeps shelf words and connectors out of the sections', () => {
    const known = new Set(words.map((word) => word.key))
    const unknown = dictionaryEntries(FLAVORS).filter((flavor) => !known.has(itemKey(flavor)))
    expect(unknown).toEqual([])
    const outside = [...dictionaryEntries(SHELF_WORDS), ...dictionaryEntries(CONNECTORS)]
    expect(outside.filter((word) => known.has(itemKey(word)))).toEqual([])
  })
})
