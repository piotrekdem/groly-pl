<script lang="ts">
	// "How to get a key and an address?": closed until asked, a few steps for the
	// chosen engine, links that open in a new tab only when clicked.
	import { t } from '#lib/i18n.svelte';
	import { helpFor } from '#lib/receiptEngineHelp';
	import type { EngineId, OpenAiPreset } from '#lib/receiptEngineForm';

	let { engine, preset = null }: { engine: EngineId; preset?: OpenAiPreset | null } = $props();
	const messages = t as unknown as Record<string, string>;
	const guides = $derived(helpFor(engine, preset));
</script>

{#if guides.length}
	<details class="engine-help" data-testid="engine-help" data-engine={engine}>
		<summary>{messages.receipt_engine_help_title}</summary>
		{#each guides as guide (guide.id)}
			<section data-guide={guide.id}>
				{#if guides.length > 1}<h3>{messages[guide.title]}</h3>{/if}
				<ol>
					{#each guide.steps as step (step.text)}
						<li>{messages[step.text]}{#if step.link}{' '}<a href={step.link.href} target="_blank" rel="noopener noreferrer">{messages[step.link.label]} ↗</a>{/if}</li>
					{/each}
				</ol>
			</section>
		{/each}
	</details>
{/if}

<style>
	.engine-help { font-size: 12.5px; color: var(--color-on-surface); }
	.engine-help summary { cursor: pointer; font-weight: 600; color: var(--color-primary); }
	.engine-help section { margin-top: 8px; }
	.engine-help h3 { font-size: 12.5px; font-weight: 650; }
	.engine-help ol { margin-top: 4px; padding-left: 18px; list-style: decimal; display: grid; gap: 4px; }
	.engine-help a { color: var(--color-primary); font-weight: 600; text-decoration: underline; }
</style>
