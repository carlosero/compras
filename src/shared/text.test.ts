import { describe, expect, it } from 'vitest'
import { cleanName, isOnlyQuantity, itemKey, type ParsedEntry, parseEntry, plainText } from './text'

describe('parseEntry', () => {
  const one = (name: string, quantity = ''): ParsedEntry[] => [{ name, quantity }]

  it.each<[string, ParsedEntry[]]>([
    // Plain names: first letter in capitals, single spaces
    ['leche', one('Leche')],
    ['  pan   integral ', one('Pan integral')],
    ['papel de baño', one('Papel de baño')],
    ['Queso Oaxaca', one('Queso Oaxaca')],
    // A number at the start
    ['2 aguacates', one('Aguacates', '2')],
    ['10 huevos', one('Huevos', '10')],
    ['12 tortillas de harina', one('Tortillas de harina', '12')],
    ['1.5 kg de pollo', one('Pollo', '1.5 kg')],
    ['1,5 kg de queso', one('Queso', '1,5 kg')],
    ['1/2 kg de jamón', one('Jamón', '1/2 kg')],
    ['½ kg de jamón', one('Jamón', '½ kg')],
    // With a unit, and an optional «de» / «of»
    ['1 galón de leche', one('Leche', '1 galón')],
    ['1 galon de leche', one('Leche', '1 galon')],
    ['2 lb pechuga de pollo', one('Pechuga de pollo', '2 lb')],
    ['2 libras de carne molida', one('Carne molida', '2 libras')],
    ['3 latas de atún', one('Atún', '3 latas')],
    ['1 paquete de tortillas', one('Tortillas', '1 paquete')],
    ['4 rollos de papel de baño', one('Papel de baño', '4 rollos')],
    ['2 lbs of chicken', one('Chicken', '2 lbs')],
    ['1 bag of rice', one('Rice', '1 bag')],
    ['500g de carne molida', one('Carne molida', '500 g')],
    ['2kg naranjas', one('Naranjas', '2 kg')],
    // A half after the unit is part of the quantity
    ['un kilo y medio de carne molida', one('Carne molida', '1 kilo y medio')],
    ['2 kilos y medio de papas', one('Papas', '2 kilos y medio')],
    ['una libra y media de queso', one('Queso', '1 libra y media')],
    ['2kg y medio de papas', one('Papas', '2 kg y medio')],
    // And only there
    ['pan y medio', one('Pan y medio')],
    ['2 panes y medio', one('Panes y medio', '2')],
    ['kilo y medio de papas', one('Kilo y medio de papas')],
    // Without a name, the text is not lost: like «un kilo»
    ['un kilo y medio', one('Kilo y medio')],
    // A whole number and a fraction
    ['1 1/2 kg de arroz', one('Arroz', '1 1/2 kg')],
    ['1 ½ kg de arroz', one('Arroz', '1 ½ kg')],
    ['1 1/2kg de arroz', one('Arroz', '1 1/2 kg')],
    ['1 1/2 aguacates', one('Aguacates', '1 1/2')],
    ['1 1/2 kg', one('Kg', '1 1/2')],
    // Not a quantity from the fraction on: read as before
    ['1 1/2foo x3', one('1/2foo x3', '1')],
    // Numbers in words
    ['dos aguacates', one('Aguacates', '2')],
    ['doce huevos', one('Huevos', '12')],
    ['una docena de huevos', one('Huevos', '1 docena')],
    ['media docena de huevos', one('Huevos', '1/2 docena')],
    ['medio kilo de queso', one('Queso', '1/2 kilo')],
    ['a dozen eggs', one('Eggs', '1 dozen')],
    ['two apples', one('Apples', '2')],
    // Just one is no quantity
    ['un aguacate', one('Aguacate')],
    ['una lechuga', one('Lechuga')],
    ['a banana', one('Banana')],
    // Products that start like a quantity
    ['media crema', one('Media crema')],
    ['half and half', one('Half and half')],
    ['7up', one('7up')],
    ['2 bolsas', one('Bolsas', '2')],
    // Words that every object has are not numbers
    ['constructor azul', one('Constructor azul')],
    ['toString', one('ToString')],
    ['__proto__ rojo', one('__proto__ rojo')],
    ['valueOf 2', one('ValueOf 2')],
    // A multiplier
    ['tortillas x3', one('Tortillas', '3')],
    ['huevos x 12', one('Huevos', '12')],
    ['limones ×6', one('Limones', '6')],
    ['2x huevos', one('Huevos', '2')],
    ['Coca-Cola 2 litros', one('Coca-Cola 2 litros')],
  ])('%j', (text, expected) => {
    expect(parseEntry(text)).toEqual(expected)
  })

  it('reads several entries separated by commas or line breaks', () => {
    expect(parseEntry('leche, huevos, 2 aguacates')).toEqual([
      { name: 'Leche', quantity: '' },
      { name: 'Huevos', quantity: '' },
      { name: 'Aguacates', quantity: '2' },
    ])
    expect(parseEntry('café\n\n1 galón de leche\r\ntortillas x3,pan')).toEqual([
      { name: 'Café', quantity: '' },
      { name: 'Leche', quantity: '1 galón' },
      { name: 'Tortillas', quantity: '3' },
      { name: 'Pan', quantity: '' },
    ])
  })

  it('keeps a decimal comma inside a quantity', () => {
    expect(parseEntry('1,5 kg de queso, pan')).toEqual([
      { name: 'Queso', quantity: '1,5 kg' },
      { name: 'Pan', quantity: '' },
    ])
  })

  it('skips empty entries and names without letters or digits', () => {
    expect(parseEntry(' , ,\n')).toEqual([])
    expect(parseEntry('leche, !!!, ')).toEqual([{ name: 'Leche', quantity: '' }])
  })

  it('cuts names at 80 characters and quantities at 30', () => {
    expect(parseEntry('a'.repeat(100))[0]?.name).toHaveLength(80)
    // A cut that ends in a space drops it.
    const [entry] = parseEntry(`${'muy '.repeat(30)}largo`)
    expect(entry?.name).toHaveLength(79)
    const [x] = parseEntry(`pan x${'9'.repeat(40)}`)
    expect(x?.quantity).toHaveLength(30)
    const [half] = parseEntry(`${'9'.repeat(20)} kilos y medio de pan`)
    expect(half?.name).toBe('Pan')
    expect(half?.quantity).toHaveLength(30)
  })
})

describe('isOnlyQuantity', () => {
  it.each([
    '1 kg',
    '1,5 kg',
    '1/2 kg',
    '1 1/2 kg',
    '1 ½ kg',
    '½ kilo',
    '500g',
    '2',
    'dos',
    'una docena',
    'a dozen',
    'media docena',
    'medio kilo',
    'un kilo y medio',
    'docena y media',
    '2 kg de',
    '2 lbs of',
    'media docena de',
    '(1 galón)',
    '2 bolsas',
    '2x bolsas',
    'bolsas x3',
    'bolsas x 3',
  ])('%j says how much and not what', (text) => {
    expect(isOnlyQuantity(text)).toBe(true)
  })

  it.each([
    // A unit without a number is a product.
    'bolsas',
    'Docena',
    'caja de',
    // With a name, wherever it is
    '1 kg de arroz',
    'arroz 1 kg',
    'un kilo y medio de carne',
    'una lechuga',
    '2 cafés',
    '2 bolsas de basura',
    'Leche 2%',
    // Products made of numbers and halves
    '7up',
    'media crema',
    '1 media',
    'half & half',
    '2 half and half',
    '1 carton of half and half',
    // A word that every object has is not a number.
    'constructor',
    '¡!',
    '',
  ])('%j does not', (text) => {
    expect(isOnlyQuantity(text)).toBe(false)
  })
})

describe('itemKey', () => {
  it.each<[string, string]>([
    // Case, accents and signs do not matter
    ['Leche', 'lech'],
    ['LECHE', 'lech'],
    ['¡Plátanos!', 'platano'],
    ['Piña', 'pina'],
    ['  pan   integral ', 'pan integral'],
    ['Coca-Cola', 'coca cola'],
    // Singular and plural, in Spanish and English
    ['tomates', 'tomat'],
    ['tomate', 'tomat'],
    ['limones', 'limon'],
    ['limón', 'limon'],
    ['nueces', 'nuec'],
    ['nuez', 'nuec'],
    ['berries', 'berri'],
    ['berry', 'berri'],
    ['huevos', 'huevo'],
    ['huevo', 'huevo'],
    ['eggs', 'egg'],
    ['egg', 'egg'],
    ['potatoes', 'potato'],
    ['potato', 'potato'],
    ['cafés', 'caf'],
    ['café', 'caf'],
    ['maíz', 'maic'],
    ['maíces', 'maic'],
    // Short words stay
    ['pan', 'pan'],
    ['té', 'te'],
    ['ajo', 'ajo'],
    // Phrases
    ['Pechuga de pollo', 'pechuga de pollo'],
    ['pechugas de pollo', 'pechuga de pollo'],
    ['Tortillas de maíz', 'tortilla de maic'],
    // Nothing to key
    ['!!!', ''],
  ])('%j → %j', (name, key) => {
    expect(itemKey(name)).toBe(key)
  })

  it('makes singular and plural the same item', () => {
    const pairs = [
      ['Aguacate', 'aguacates'],
      ['Plátano', 'PLATANOS'],
      ['Jabón de trastes', 'jabones de trastes'],
      ['Apple', 'apples'],
      ['Cherry', 'cherries'],
    ] as const
    for (const [a, b] of pairs) expect(itemKey(a)).toBe(itemKey(b))
  })
})

describe('plainText and cleanName', () => {
  it('normalize for comparing and for storing', () => {
    expect(plainText('Jalapeño, ¿sí?')).toBe('jalapeno si')
    expect(cleanName('  leche   de  almendra ')).toBe('Leche de almendra')
    expect(cleanName('iPhone')).toBe('IPhone')
    expect(cleanName('')).toBe('')
  })
})
