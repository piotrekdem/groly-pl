// "How to get a key and an address?": a few steps for the chosen engine or preset,
// with plain external links the admin opens with a click (the app itself asks no
// outside service for anything).
import type { EngineId, OpenAiPreset } from './receiptEngineForm';

export type HelpLink = { href: string; label: string };
export type HelpGuide = { id: 'azure' | 'gemini' | 'openrouter' | 'local'; title: string; steps: Array<{ text: string; link?: HelpLink }> };

export const HELP_LINKS = {
	azureAccount: 'https://azure.microsoft.com/en-us/pricing/purchase-options/azure-account',
	azurePortal: 'https://portal.azure.com',
	gemini: 'https://aistudio.google.com/apikey',
	openrouter: 'https://openrouter.ai/keys'
} as const;

/** Message keys of every guide (each one in all four languages). */
export const GUIDES: HelpGuide[] = [
	{ id: 'azure', title: 'receipt_engine_help_azure_title', steps: [
		{ text: 'receipt_engine_help_azure_1', link: { href: HELP_LINKS.azureAccount, label: 'receipt_engine_help_link_azure_account' } },
		{ text: 'receipt_engine_help_azure_2', link: { href: HELP_LINKS.azurePortal, label: 'receipt_engine_help_link_azure_portal' } },
		{ text: 'receipt_engine_help_azure_3' },
		{ text: 'receipt_engine_help_azure_4' }
	] },
	{ id: 'gemini', title: 'receipt_engine_help_gemini_title', steps: [
		{ text: 'receipt_engine_help_gemini_1', link: { href: HELP_LINKS.gemini, label: 'receipt_engine_help_link_gemini' } },
		{ text: 'receipt_engine_help_paste_key' },
		{ text: 'receipt_engine_help_pick_model' }
	] },
	{ id: 'openrouter', title: 'receipt_engine_help_openrouter_title', steps: [
		{ text: 'receipt_engine_help_openrouter_1', link: { href: HELP_LINKS.openrouter, label: 'receipt_engine_help_link_openrouter' } },
		{ text: 'receipt_engine_help_paste_key' },
		{ text: 'receipt_engine_help_pick_model' }
	] },
	{ id: 'local', title: 'receipt_engine_help_local_title', steps: [
		{ text: 'receipt_engine_help_local_1' },
		{ text: 'receipt_engine_help_local_2' },
		{ text: 'receipt_engine_help_local_3' },
		{ text: 'receipt_engine_help_local_4' }
	] }
];

/**
 * The guides for the chosen engine: Azure; for an OpenAI-compatible service the
 * guide of its preset (Ollama and llama-server share the local one), or all three
 * while no preset is chosen (first setup). None for the built-in engines.
 */
export function helpFor(engine: EngineId, preset: OpenAiPreset | null = null): HelpGuide[] {
	const pick = (...ids: HelpGuide['id'][]) => GUIDES.filter(guide => ids.includes(guide.id));
	if (engine === 'azure') return pick('azure');
	if (engine !== 'openai') return [];
	if (preset === 'gemini') return pick('gemini');
	if (preset === 'openrouter') return pick('openrouter');
	if (preset === 'ollama' || preset === 'llama_server') return pick('local');
	return pick('gemini', 'openrouter', 'local');
}

/** Every message key the guides use. */
export function helpMessageKeys(): string[] {
	return [...new Set(['receipt_engine_help_title', ...GUIDES.flatMap(guide => [guide.title, ...guide.steps.flatMap(step => [step.text, ...(step.link ? [step.link.label] : [])])])])];
}
