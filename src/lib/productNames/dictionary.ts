// Local grocery dictionary for alternative product names (PL, FR, EN, DE).
// Everything here runs inside the container: no translation service is used.
// Bump DICTIONARY_VERSION after changing entries so automatic names are rebuilt.

export const PRODUCT_NAME_LOCALES = ['pl', 'fr', 'en', 'de'] as const;
export type ProductNameLocale = typeof PRODUCT_NAME_LOCALES[number];

export const DICTIONARY_VERSION = 4;

/**
 * Nouns and fixed phrases: `pl | fr | en | de`. In each language the first form is
 * the one written out; `:g` gives its grammatical gender (pl/de: m, f, n, p; fr: m, f,
 * mp, fp) and the forms after commas are only recognised (plurals, synonyms).
 */
export const NOUNS = `
mleko:n | lait:m | milk | Milch:f
mleko pełne:n, mleko pełnotłuste | lait entier:m | whole milk, full-fat milk | Vollmilch:f
mleko odtłuszczone:n, mleko chude | lait écrémé:m | skimmed milk, skim milk | Magermilch:f
mleko półtłuste:n | lait demi-écrémé:m | semi-skimmed milk | fettarme Milch:f
mleko kokosowe:n | lait de coco:m | coconut milk | Kokosmilch:f
mleko owsiane:n, napój owsiany | lait d'avoine:m, boisson à l'avoine | oat milk | Hafermilch:f
mleko sojowe:n, napój sojowy | lait de soja:m | soy milk, soya milk | Sojamilch:f
masło:n | beurre:m | butter | Butter:f
masło orzechowe:n | beurre de cacahuète:m, beurre de cacahuètes | peanut butter | Erdnussbutter:f
ser:m, sery | fromage:m, fromages | cheese | Käse:m
ser żółty:m | fromage à pâte pressée:m | hard cheese | Schnittkäse:m
twaróg:m, ser biały | fromage blanc:m | quark | Quark:m
jogurt:m, jogurty | yaourt:m, yaourts, yogourt | yogurt, yoghurt, yogurts | Joghurt:m, Jogurt
jogurt naturalny:m | yaourt nature:m | plain yogurt, natural yogurt | Naturjoghurt:m
jogurt grecki:m | yaourt grec:m | greek yogurt | griechischer Joghurt:m
śmietana:f, śmietanka | crème:f, crème fraîche | cream | Sahne:f
kefir:m | kéfir:m | kefir | Kefir:m
maślanka:f | babeurre:m | buttermilk | Buttermilch:f
jajka:p, jajko, jaja, jajek | œufs:mp, oeufs, œuf, oeuf | eggs, egg | Eier:p, Ei
chleb:m | pain:m | bread | Brot:n
chleb żytni:m | pain de seigle:m | rye bread | Roggenbrot:n
chleb pełnoziarnisty:m | pain complet:m | wholemeal bread, whole grain bread | Vollkornbrot:n
bułki:p, bułka, bułek | petits pains:mp, petit pain | bread rolls, bread roll, rolls | Brötchen:p
bagietka:f | baguette:f | baguette | Baguette:n
rogaliki:p, rogalik, croissanty, croissant | croissants:mp, croissant | croissants, croissant | Croissants:p, Croissant
mąka:f | farine:f | flour | Mehl:n
cukier:m | sucre:m | sugar | Zucker:m
sól:f | sel:m | salt | Salz:n
pieprz:m | poivre:m | pepper | Pfeffer:m
ryż:m | riz:m | rice | Reis:m
makaron:m | pâtes:fp | pasta | Nudeln:p
kasza gryczana:f | sarrasin:m | buckwheat | Buchweizen:m
płatki owsiane:p | flocons d'avoine:mp | rolled oats, oat flakes, oats | Haferflocken:p
płatki kukurydziane:p | pétales de maïs:mp | cornflakes | Cornflakes:p
musli:n, müsli | muesli:m | muesli | Müsli:n
olej:m | huile:f | oil | Öl:n
oliwa:f, oliwa z oliwek | huile d'olive:f | olive oil | Olivenöl:n
olej rzepakowy:m | huile de colza:f | rapeseed oil, canola oil | Rapsöl:n
olej słonecznikowy:m | huile de tournesol:f | sunflower oil | Sonnenblumenöl:n
ocet:m | vinaigre:m | vinegar | Essig:m
miód:m | miel:m | honey | Honig:m
dżem:m | confiture:f | jam | Marmelade:f
ketchup:m | ketchup:m | ketchup | Ketchup:m
musztarda:f | moutarde:f | mustard | Senf:m
majonez:m | mayonnaise:f | mayonnaise, mayo | Mayonnaise:f
przecier pomidorowy:m, passata | coulis de tomates:m | tomato passata, passata | passierte Tomaten:p
koncentrat pomidorowy:m | concentré de tomates:m, concentré de tomate, concentré tomate, conc tom, conc tomate, double concentré de tomates | tomato paste, tomato puree | Tomatenmark:n
drożdże:p | levure:f | yeast | Hefe:f
proszek do pieczenia:m | levure chimique:f | baking powder | Backpulver:n
kawa:f | café:m | coffee | Kaffee:m
kawa ziarnista:f | café en grains:m | coffee beans | Kaffeebohnen:p
herbata:f | thé:m | tea | Tee:m
kakao:n | cacao:m | cocoa | Kakao:m
czekolada:f | chocolat:m | chocolate | Schokolade:f
woda:f | eau:f | water | Wasser:n
woda mineralna:f | eau minérale:f | mineral water | Mineralwasser:n
woda gazowana:f | eau gazeuse:f | sparkling water | Sprudelwasser:n
woda niegazowana:f | eau plate:f | still water | stilles Wasser:n
sok:m | jus:m | juice | Saft:m
sok pomarańczowy:m | jus d'orange:m | orange juice | Orangensaft:m
sok jabłkowy:m | jus de pomme:m | apple juice | Apfelsaft:m
piwo:n | bière:f | beer | Bier:n
wino:n | vin:m | wine | Wein:m
jabłka:p, jabłko | pommes:fp, pomme | apples, apple | Äpfel:p, Apfel
banany:p, banan | bananes:fp, banane | bananas, banana | Bananen:p, Banane
gruszki:p, gruszka | poires:fp, poire | pears, pear | Birnen:p, Birne
pomarańcze:p, pomarańcza | oranges:fp, orange | oranges, orange | Orangen:p, Orange
cytryny:p, cytryna | citrons:mp, citron | lemons, lemon | Zitronen:p, Zitrone
limonki:p, limonka | citrons verts:mp, citron vert | limes, lime | Limetten:p, Limette
mandarynki:p, mandarynka | mandarines:fp, mandarine | mandarins, tangerines | Mandarinen:p, Mandarine
truskawki:p, truskawka | fraises:fp, fraise | strawberries, strawberry | Erdbeeren:p, Erdbeere
maliny:p, malina | framboises:fp, framboise | raspberries, raspberry | Himbeeren:p, Himbeere
borówki:p, borówka, jagody | myrtilles:fp, myrtille | blueberries, blueberry | Heidelbeeren:p, Blaubeeren
winogrona:p, winogrono | raisins:mp, raisin | grapes, grape | Weintrauben:p, Trauben
śliwki:p, śliwka | prunes:fp, prune | plums, plum | Pflaumen:p, Pflaume
brzoskwinie:p, brzoskwinia | pêches:fp, pêche | peaches, peach | Pfirsiche:p, Pfirsich
arbuz:m | pastèque:f | watermelon | Wassermelone:f
ananas:m | ananas:m | pineapple | Ananas:f
awokado:n | avocat:m | avocado | Avocado:f
ziemniaki:p, ziemniak, kartofle | pommes de terre:fp, pomme de terre | potatoes, potato | Kartoffeln:p, Kartoffel
pomidory:p, pomidor | tomates:fp, tomate | tomatoes, tomato | Tomaten:p, Tomate
ogórki:p, ogórek | concombres:mp, concombre | cucumbers, cucumber | Gurken:p, Gurke
ogórki konserwowe:p, ogórek konserwowy, korniszony, korniszon | cornichons:mp, cornichon | gherkins, gherkin | Gewürzgurken:p, Gewürzgurke
marchew:f, marchewka, marchewki | carottes:fp, carotte | carrots, carrot | Karotten:p, Karotte, Möhren
cebula:f, cebule | oignons:mp, oignon | onions, onion | Zwiebeln:p, Zwiebel
czosnek:m | ail:m | garlic | Knoblauch:m
papryka:f | poivron:m, poivrons | bell pepper, peppers | Paprika:f
sałata:f | laitue:f, salade | lettuce | Kopfsalat:m, Salat
kapusta:f | chou:m | cabbage | Kohl:m
brokuły:p, brokuł | brocolis:mp, brocoli | broccoli | Brokkoli:m
kalafior:m | chou-fleur:m | cauliflower | Blumenkohl:m
szpinak:m | épinards:mp, épinard | spinach | Spinat:m
pieczarki:p, pieczarka | champignons:mp, champignon | mushrooms, mushroom | Champignons:p, Pilze
cukinia:f | courgette:f | courgette, zucchini | Zucchini:f
bakłażan:m | aubergine:f | aubergine, eggplant | Aubergine:f
kukurydza:f | maïs:m | sweetcorn, corn | Mais:m
kukurydza konserwowa:f, kukurydza z puszki | maïs doux:m, maïs jeunes grains, maïs en conserve | tinned sweetcorn, canned sweetcorn, canned corn | Dosenmais:m, Gemüsemais
aromat waniliowy:m, aromat wanilii | arôme vanille:m, arôme de vanille | vanilla flavouring, vanilla flavoring | Vanillearoma:n
groszek:m | petits pois:mp | peas | Erbsen:p
fasola:f | haricots:mp | beans | Bohnen:p
ciecierzyca:f | pois chiches:mp | chickpeas | Kichererbsen:p
soczewica:f | lentilles:fp | lentils | Linsen:p
seler:m | céleri:m | celery | Sellerie:m
por:m | poireau:m | leek | Lauch:m
buraki:p, burak | betteraves:fp, betterave | beetroot, beets | Rote Bete:f
rzodkiewki:p, rzodkiewka | radis:mp | radishes, radish | Radieschen:p
pietruszka:f | persil:m | parsley | Petersilie:f
koperek:m, koper | aneth:m | dill | Dill:m
bazylia:f | basilic:m | basil | Basilikum:n
mięso:n | viande:f | meat | Fleisch:n
mięso mielone:n | viande hachée:f, haché | minced meat, mince | Hackfleisch:n
kurczak:m | poulet:m | chicken | Hähnchen:n
pierś z kurczaka:f, filet z kurczaka | blanc de poulet:m, filet de poulet | chicken breast | Hähnchenbrust:f
indyk:m | dinde:f | turkey | Pute:f
wołowina:f | bœuf:m, boeuf | beef | Rindfleisch:n
wieprzowina:f | porc:m | pork | Schweinefleisch:n
szynka:f | jambon:m | ham | Schinken:m
boczek:m | lardons:mp | bacon | Speck:m
kiełbasa:f | saucisse:f | sausage | Wurst:f
kiełbaski merguez:p, merguez | merguez:fp | merguez sausages, merguez | Merguez:p
parówki:p | saucisses:fp | frankfurters, hot dogs | Würstchen:p
ryba:f | poisson:m | fish | Fisch:m
łosoś:m | saumon:m | salmon | Lachs:m
tuńczyk:m | thon:m | tuna | Thunfisch:m
krewetki:p | crevettes:fp | prawns, shrimp | Garnelen:p
orzechy:p | noix:fp | nuts | Nüsse:p
migdały:p | amandes:fp | almonds | Mandeln:p
rodzynki:p | raisins secs:mp | raisins | Rosinen:p
chipsy:p | chips:fp | crisps, chips | Chips:p
ciastka:p, ciasteczka | biscuits:mp | biscuits, cookies | Kekse:p
lody:p | glace:f | ice cream | Eis:n
papier toaletowy:m | papier toilette:m | toilet paper | Toilettenpapier:n
ręczniki papierowe:p | essuie-tout:m | paper towels, kitchen roll | Küchenrolle:f
serwetki:p, serwetka, serwetki papierowe | serviettes en papier:fp, serviettes papier, serviette papier | napkins, napkin, paper napkins, serviettes | Servietten:p, Papierservietten, Serviette
płyn do naczyń:m | liquide vaisselle:m | washing-up liquid, dish soap | Spülmittel:n
proszek do prania:m | lessive:f | laundry detergent | Waschmittel:n
mydło:n | savon:m | soap | Seife:f
szampon:m | shampooing:m, shampoing | shampoo | Shampoo:n
pasta do zębów:f | dentifrice:m | toothpaste | Zahnpasta:f
worki na śmieci:p | sacs poubelle:mp | bin bags, garbage bags | Müllbeutel:p
`;

/**
 * Adjectives: `pl | fr | en | de`. Slash-separated forms follow the language's
 * gender order (pl/de: m/f/n/p, fr: m/f/mp/fp); one form means invariable.
 * Forms after commas are only recognised.
 */
export const ADJECTIVES = `
świeży/świeża/świeże/świeże | frais/fraîche/frais/fraîches | fresh | frischer/frische/frisches/frische
bio, ekologiczny, ekologiczna, ekologiczne, eko | bio | organic | Bio
odtłuszczony/odtłuszczona/odtłuszczone/odtłuszczone | écrémé/écrémée/écrémés/écrémées | skimmed | entrahmter/entrahmte/entrahmtes/entrahmte
bez laktozy | sans lactose | lactose-free | laktosefreier/laktosefreie/laktosefreies/laktosefreie
bez glutenu | sans gluten | gluten-free | glutenfreier/glutenfreie/glutenfreies/glutenfreie
pełnoziarnisty/pełnoziarnista/pełnoziarniste/pełnoziarniste | complet/complète/complets/complètes | wholemeal, whole grain, wholegrain | Vollkorn
naturalny/naturalna/naturalne/naturalne | nature | natural, plain | Natur
mrożony/mrożona/mrożone/mrożone | surgelé/surgelée/surgelés/surgelées | frozen | tiefgekühlter/tiefgekühlte/tiefgekühltes/tiefgekühlte
wędzony/wędzona/wędzone/wędzone | fumé/fumée/fumés/fumées | smoked | geräucherter/geräucherte/geräuchertes/geräucherte
gotowany/gotowana/gotowane/gotowane | cuit/cuite/cuits/cuites | cooked | gekochter/gekochte/gekochtes/gekochte
suszony/suszona/suszone/suszone | séché/séchée/séchés/séchées | dried | getrockneter/getrocknete/getrocknetes/getrocknete
mielony/mielona/mielone/mielone | moulu/moulue/moulus/moulues | ground | gemahlener/gemahlene/gemahlenes/gemahlene
czerwony/czerwona/czerwone/czerwone | rouge/rouge/rouges/rouges | red | roter/rote/rotes/rote
biały/biała/białe/białe | blanc/blanche/blancs/blanches | white | weißer/weiße/weißes/weiße
zielony/zielona/zielone/zielone | vert/verte/verts/vertes | green | grüner/grüne/grünes/grüne
żółty/żółta/żółte/żółte | jaune/jaune/jaunes/jaunes | yellow | gelber/gelbe/gelbes/gelbe
czarny/czarna/czarne/czarne | noir/noire/noirs/noires | black | schwarzer/schwarze/schwarzes/schwarze
słodki/słodka/słodkie/słodkie | doux/douce/doux/douces | sweet | süßer/süße/süßes/süße
ostry/ostra/ostre/ostre | piquant/piquante/piquants/piquantes | hot, spicy | scharfer/scharfe/scharfes/scharfe
`;
