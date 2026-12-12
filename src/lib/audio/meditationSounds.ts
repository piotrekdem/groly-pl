export type MeditationSound = {
	filename: string;
	labelDe: string;
	labelEn: string;
	labelPl: string;
};

export const MEDITATION_SOUNDS: MeditationSound[] = [
	{ filename: 'zen-tone-deep.mp3', labelDe: 'Zen-Ton tief',   labelEn: 'Zen Tone Deep', labelPl: 'Głęboki ton zen' },
	{ filename: 'zen-tone-mid.mp3',  labelDe: 'Zen-Ton mittel', labelEn: 'Zen Tone Mid', labelPl: 'Średni ton zen' },
	{ filename: 'zen-tone-high.mp3', labelDe: 'Zen-Ton hoch',   labelEn: 'Zen Tone High', labelPl: 'Wysoki ton zen' },
	{ filename: 'tone-mid-high.mp3', labelDe: 'Heller Ton',     labelEn: 'Bright Tone', labelPl: 'Jasny ton' },
	{ filename: 'auk-zen-gong.mp3',  labelDe: 'Zen-Gong',       labelEn: 'Zen Gong', labelPl: 'Gong zen' }
];

export const DEFAULT_MEDITATION_SOUND = 'zen-tone-mid.mp3';
