import { formatCalendarDate, formatClockTime, formatTime } from '#lib/dates';
import { userSettings } from '#lib/userSettings.svelte';
import { currentLang } from '#lib/i18n.svelte';

export function displayDate(date: Date, options: Intl.DateTimeFormatOptions, locale: string = currentLang()): string {
	return formatCalendarDate(date, userSettings.dateFormat, options, locale);
}

export function displayTime(value: number | string, locale: string = currentLang()): string {
	return typeof value === 'string'
		? formatClockTime(value, userSettings.timeFormat)
		: formatTime(value, userSettings.timeFormat, locale);
}

export function displayDateTime(date: Date, options: Intl.DateTimeFormatOptions, locale: string = currentLang()): string {
	if (!userSettings.dateFormat && !userSettings.timeFormat) {
		return date.toLocaleString(locale, { ...options, hour: '2-digit', minute: '2-digit' });
	}
	return `${displayDate(date, options, locale)} · ${displayTime(date.getTime(), locale)}`;
}
