// The list's own dictionary, in Spanish and English: what it knows of each
// section, written as people write it. Every entry is compared by itemKey, so
// capitals, accents and plurals do not matter («Plátanos» = «platano»). An
// entry of several words is a phrase; phrases are the exceptions to the core
// word («crema de cacahuate» is not cream, «hot dog» is not a dog).

import type { SectionId } from './index'

/** Entries separated by commas; line breaks only group them for reading. */
export const DICTIONARY: Record<SectionId, string> = {
  produce: `
    aguacate, plátano, banana, banano, manzana, pera, naranja, mandarina, toronja, limón, lima,
    fresa, frambuesa, zarzamora, mora, arándano, uva, cereza, durazno, chabacano, ciruela,
    mango, papaya, piña, sandía, melón, kiwi, guayaba, granada, higo, coco, maracuyá,
    tamarindo, nectarina, mamey, pitaya, lichi, carambola, tejocote, fruta,
    tomate, jitomate, tomatillo, cebolla, cebollín, cebollita, ajo, papa, patata, camote,
    zanahoria, lechuga, espinaca, acelga, col, repollo, coliflor, brócoli, apio, pepino,
    calabaza, calabacita, calabacín, chayote, berenjena, pimiento, chile, jalapeño, serrano,
    poblano, habanero, elote, maíz, ejote, chícharo, haba, nopal, champiñón, hongo, seta,
    rábano, betabel, remolacha, nabo, puerro, poro, espárrago, alcachofa, jícama, jengibre,
    cilantro, perejil, albahaca, hierbabuena, menta, romero, tomillo, eneldo, epazote,
    verdolaga, quelite, germinado, arúgula, kale, ensalada, verdura, flor, planta, girasol,
    avocado, apple, pear, orange, tangerine, clementine, grapefruit, lemon, lime, strawberry,
    raspberry, blackberry, blueberry, cranberry, berry, grape, cherry, peach, plum, apricot,
    pineapple, watermelon, cantaloupe, honeydew, pomegranate, fig, coconut, fruit,
    tomato, onion, scallion, shallot, garlic, potato, yam, carrot, lettuce, spinach, chard,
    cabbage, cauliflower, broccoli, celery, cucumber, zucchini, squash, pumpkin, eggplant,
    pepper, corn, mushroom, radish, beet, turnip, leek, asparagus, artichoke, ginger, parsley,
    basil, mint, rosemary, thyme, dill, salad, sprouts, herbs, vegetable,
    veggies, flower, bouquet, plant,
    green beans, spring mix, mixed greens, salad greens, collard greens, mustard greens,
    col de bruselas, tomate cherry, flor de calabaza
  `,
  dairy: `
    leche, yogur, yogurt, yoghurt, jocoque, kéfir, búlgaros, queso, panela, requesón,
    mantequilla, margarina, crema, nata, huevo, mozzarella, parmesano, manchego, cheddar,
    gouda, cotija, asadero, ricotta, feta, brie, camembert, provolone, burrata,
    milk, buttermilk, cheese, butter, margarine, cream, creamer, egg, parmesan,
    leche de almendra, half and half, half & half, pepper jack
  `,
  meat: `
    carne, res, cerdo, puerco, pollo, pavo, pechuga, muslo, pierna, ala, alita, milanesa,
    bistec, arrachera, chuleta, costilla, filete, lomo, falda, suadero, barbacoa, carnitas,
    chorizo, longaniza, salchicha, jamón, tocino, salami, pepperoni, mortadela, cecina,
    pescado, salmón, tilapia, bagre, trucha, robalo, huachinango, mojarra, bacalao, merluza,
    camarón, langosta, langostino, cangrejo, jaiba, pulpo, calamar, almeja, ostión, ostra,
    mejillón, surimi, hamburguesa, albóndiga, cordero, borrego, cabrito, conejo, pato,
    hígado, lengua, tripa, menudo, birria,
    meat, beef, pork, chicken, turkey, breast, thigh, drumstick, wing, steak, sirloin, ribeye,
    brisket, roast, chop, rib, tenderloin, sausage, bratwurst, kielbasa, ham, bacon,
    prosciutto, bologna, hotdog, frank, wiener, fish, cod, catfish, trout, halibut, shrimp,
    prawn, lobster, crab, scallop, clam, mussel, oyster, squid, calamari, octopus, lamb, veal,
    duck, burger, hamburger, patty, meatball,
    hot dog, queso de puerco
  `,
  aisles: `
    arroz, frijol, lenteja, garbanzo, avena, cereal, granola, harina, azúcar, sal, pimienta,
    aceite, vinagre, mayonesa, mostaza, catsup, ketchup, salsa, mole, consomé, caldo, sopa,
    fideo, pasta, espagueti, macarrón, ramen, atún, sardina, aceituna, alcaparra, pepinillo,
    chipotle, puré, mermelada, miel, cajeta, cacahuate, maní, nuez, almendra, pistache,
    semilla, chía, linaza, pasas, jamaica, galleta, pan, bolillo, telera, baguette, croissant,
    cuernito, concha, dona, pastel, panqué, pay, tortilla, tostada, totopo, chocolate, cacao,
    café, té, endulzante, stevia, gelatina, maicena, fécula, levadura, bicarbonato, vainilla,
    canela, comino, orégano, laurel, clavo, especias, sazonador, aderezo, vinagreta,
    palomitas, papitas, botana, nachos, dulce, caramelo, chicle, paleta, helado, nieve, hielo,
    pizza, agua, refresco, jugo, néctar, cerveza, vino, tequila, mezcal, ron, vodka, whisky,
    licor, sidra, suero, comida, croquetas, fórmula,
    detergente, jabón, suavizante, cloro, blanqueador, limpiador, desinfectante, lavatrastes,
    esponja, fibra, escoba, trapeador, cubeta, basura, servilleta, toalla, papel, aluminio,
    guantes, insecticida, aromatizante, vela, pilas, foco, encendedor, cerillos, champú,
    shampoo, acondicionador, desodorante, cepillo, enjuague, rastrillo, pañal, toallitas,
    algodón, hisopos, cotonetes, curitas, alcohol, medicina, aspirina, paracetamol,
    ibuprofeno, vitaminas, bloqueador, repelente, maquillaje, perfume, loción, arena,
    rice, beans, lentils, chickpeas, oats, oatmeal, flour, sugar, salt, oil, vinegar, mayo,
    mayonnaise, mustard, sauce, soup, broth, stock, spaghetti, noodles, macaroni, tuna,
    sardines, olives, pickles, jam, jelly, honey, syrup, maple, peanut, almond, walnut, pecan,
    cashew, pistachio, nuts, seeds, raisins, applesauce, pesto, paste, dip, dressing, spice,
    vanilla, cinnamon, caramel,
    cornstarch, cornflakes, crackers, cookies, chips, pretzels, popcorn, candy, gum, cocoa,
    coffee, tea, filter, water, soda, juice, lemonade, beer, wine, liquor, whiskey, rum, bread,
    bagel, buns, rolls, muffin, donut, cake, pie, cheesecake, ice, popsicle, waffles, fries,
    nuggets, soap, bleach, cleaner, sponge, trash, towel, paper,
    napkins, foil, wrap, conditioner, toothpaste, toothbrush, floss, deodorant, razor,
    lotion, sunscreen, diapers, wipes, tissues, medicine, vitamins, batteries, candles,
    litter, food,
    crema de cacahuate, crema de maní, crema de almendra, crema de avellana,
    mantequilla de maní, mantequilla de cacahuate, mantequilla de almendra,
    peanut butter, almond butter, cookie butter, apple butter,
    papas fritas, papas a la francesa, leche condensada, leche evaporada, leche en polvo,
    leche de coco, media crema, crema de champiñón, crema de elote,
    crema dental, crema corporal, crema humectante, crema para manos, crema para peinar,
    crema de afeitar, condensed milk, evaporated milk, coconut milk, milk chocolate,
    ice cream, shaving cream, hand cream, cream of mushroom, cream of chicken,
    cream of celery, cream of wheat, black pepper, white pepper, lemon pepper,
    cayenne pepper, pepper flakes, chiles en vinagre, jalapeños en vinagre, maíz pozolero,
    flor de jamaica, ciruela pasa, carne seca, pork rinds, corn flakes, corn starch, corn dog,
    ginger ale, hot dog buns, hot dog bread, pan hot dog, mac and cheese, mac n cheese,
    macaroni and cheese
  `,
}

/**
 * What a thing tastes of rather than what it is: fruits, herbs and flavors.
 * In «yogurt fresa» or «leche chocolate» they give way to any other known word;
 * alone, or with nothing else known, they decide («fresas», «café molido»).
 */
export const FLAVORS = `
  fresa, frambuesa, zarzamora, mora, arándano, cereza, durazno, mango, piña, naranja,
  mandarina, limón, lima, manzana, pera, plátano, banana, uva, coco, guayaba, maracuyá,
  sandía, melón, tamarindo, tomate, jitomate, ajo, cebolla, chile, jalapeño, serrano, poblano,
  habanero, cilantro, perejil, albahaca, menta, hierbabuena, romero, jengibre, pepino,
  zanahoria, calabaza, champiñón, espinaca, elote, maíz,
  strawberry, raspberry, blueberry, blackberry, cranberry, cherry, peach, pineapple, orange,
  lemon, lime, apple, pear, grape, coconut, watermelon, tomato, garlic, onion, pepper, basil,
  mint, ginger, pumpkin, carrot, spinach, mushroom, cucumber, corn,
  chocolate, vainilla, caramelo, canela, miel, café, cajeta, nuez, almendra, cacahuate,
  vanilla, cinnamon, caramel, coffee, honey, maple, almond, peanut,
  hamburguesa, hamburger
`

/** Words that put anything in Pasillos: canned, frozen, in a jar or in powder. */
export const SHELF_WORDS = `
  lata, enlatado, enlatada, conserva, almíbar, congelado, congelada, polvo, frasco,
  can, canned, frozen, jar, powder, powdered
`

/**
 * Words that start what describes the thing: the core word comes before them
 * («jugo de naranja», «pan para hot dog», «leche sin lactosa»).
 */
export const CONNECTORS = 'de, del, con, sin, para, en, al, a, sabor, of, with, without, for, in, w'
