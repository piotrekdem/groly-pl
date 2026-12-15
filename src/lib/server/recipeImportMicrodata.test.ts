import { describe, expect, it } from 'vitest';
import { findRecipeInMicrodata } from './recipeImportMicrodata';
import { parseRecipeHtml } from './recipeImport';

describe('Schema.org Microdata recipe import', () => {
	it('imports a recipe with nested HTML properties and standard value attributes', () => {
		const html = `
			<main itemscope itemtype="https://schema.org/Recipe">
				<h1 itemprop="name">Karkówka w sosie</h1>
				<meta itemprop="description" content="Soczysta karkówka w aromatycznym sosie.">
				<img itemprop="image" src="/images/karkowka.jpg">
				<meta itemprop="recipeYield" content="4 porcje">
				<time itemprop="prepTime" datetime="PT15M">15 minut</time>
				<time itemprop="cookTime" datetime="PT1H">1 godzina</time>
				<div id="recipeIngredients">
					<ul>
						<li><span itemprop="recipeIngredient" class="ingredient-text">
							<span class="ingredient-name">1 kg karkówki - około 9-10 kotletów</span>
						</span></li>
						<li><span itemprop="recipeIngredient" class="ingredient-text">2 cebule</span></li>
						<li><span itemprop="recipeIngredient" class="ingredient-text">
							przyprawy: sól &amp; pieprz
							<meta itemprop="recipeIngredient" content="1 łyżeczka majeranku">
						</span></li>
					</ul>
				</div>
				<div itemprop="recipeInstructions">
					<p>Obsmaż mięso z obu stron.</p>
					<p>Dodaj cebulę i duś do miękkości.</p>
				</div>
				<div itemprop="nutrition" itemscope itemtype="https://schema.org/NutritionInformation">
					<meta itemprop="calories" content="350 kcal">
				</div>
			</main>
		`;

		const microdata = findRecipeInMicrodata(html);
		expect(microdata).toMatchObject({
			'@type': 'Recipe',
			name: 'Karkówka w sosie',
			recipeYield: '4 porcje',
			prepTime: 'PT15M',
			cookTime: 'PT1H'
		});

		const recipe = parseRecipeHtml(html, 'https://aniagotuje.pl/przepis/karkowka-w-sosie');
		expect(recipe).toMatchObject({
			title: 'Karkówka w sosie',
			description: 'Soczysta karkówka w aromatycznym sosie.',
			imageUrl: 'https://aniagotuje.pl/images/karkowka.jpg',
			servings: 4,
			prepTime: 15,
			cookTime: 60,
			ingredients: [
				{ amount: '1', unit: 'kg', name: 'karkówki - około 9-10 kotletów' },
				{ amount: '2', unit: null, name: 'cebule' },
				{ amount: null, unit: null, name: 'przyprawy: sól & pieprz' },
				{ amount: '1', unit: 'łyżeczka', name: 'majeranku' }
			],
			steps: [
				{ stepNumber: 1, text: 'Obsmaż mięso z obu stron.' },
				{ stepNumber: 2, text: 'Dodaj cebulę i duś do miękkości.' }
			]
		});
	});

	it('supports nested item scopes as property values and multiple itemprop names', () => {
		const html = `
			<div itemscope itemtype="https://schema.org/Recipe">
				<h1 itemprop="name">Zupa</h1>
				<div itemprop="author" itemscope itemtype="https://schema.org/Person">
					<span itemprop="name">Jan</span>
				</div>
				<meta itemprop="description headline" content="Domowa zupa">
			</div>
		`;
		expect(findRecipeInMicrodata(html)).toMatchObject({
			name: 'Zupa',
			author: { '@type': 'Person', name: 'Jan' },
			description: 'Domowa zupa',
			headline: 'Domowa zupa'
		});
	});

	it('does not mistake unrelated Microdata items for recipes', () => {
		expect(findRecipeInMicrodata(`
			<div itemscope itemtype="https://schema.org/Article">
				<h1 itemprop="name">Artykuł</h1>
			</div>
		`)).toBeNull();
	});
	it('does not interpret a finished-dish weight as a serving count', () => {
		const weightedYield = `
			<div itemscope itemtype="https://schema.org/Recipe">
				<h1 itemprop="name">Karkówka</h1>
				<meta itemprop="recipeYield" content="1580 g dania">
			</div>
		`;
		const portionYield = `
			<div itemscope itemtype="https://schema.org/Recipe">
				<h1 itemprop="name">Zupa</h1>
				<meta itemprop="recipeYield" content="5-6 porcji">
			</div>
		`;
		expect(parseRecipeHtml(weightedYield)?.servings).toBe(4);
		expect(parseRecipeHtml(portionYield)?.servings).toBe(5);
	});
});
