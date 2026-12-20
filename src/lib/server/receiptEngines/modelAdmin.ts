// The admin side of model files: the one download manager, what happens when a
// download finishes (the pair is chosen if none was), and the list for the panel.
import { db } from '#lib/db';
import { MODEL_CATALOG, totalSize, type CatalogModel } from './modelCatalog';
import { ModelDownloads, type DownloadOptions } from './modelDownload';
import { freeSpace, listModelFiles } from './modelStore';
import { applyLocalModelSettings, localModelValue, modelsDirectory, parseLocalModel } from './localModel';
import { audit, readEngineSettings, saveEngineSettings } from './settings';

let downloads: ModelDownloads | null = null;
let directoryInUse = '';

/** After a download: logged, and the new pair becomes the chosen model when none was chosen. */
export function modelDownloaded(model: CatalogModel, userId: string | null): void {
	db.transaction(tx => {
		audit(tx, userId, 'model_downloaded', { model: model.id });
		const row = readEngineSettings(tx);
		if (!parseLocalModel(row.localModel) && userId) {
			const [file, mmproj] = model.files;
			saveEngineSettings(tx, userId, { keys: {}, removeKeys: [], localModel: localModelValue({ model: file.name, mmproj: mmproj.name }) }, null);
		}
	});
	applyLocalModelSettings(readEngineSettings(db));
}

export function modelDownloads(userId: string | null = null, options: DownloadOptions = {}): ModelDownloads {
	const directory = modelsDirectory();
	if (!downloads || directoryInUse !== directory) {
		directoryInUse = directory;
		downloads = new ModelDownloads(directory, { onDone: model => modelDownloaded(model, lastUser), ...options });
	}
	if (userId) lastUser = userId;
	return downloads;
}
let lastUser: string | null = null;

/** Tests only. */
export function resetModelDownloads(): void { downloads = null; lastUser = null; }

export async function modelsOverview(hash = false) {
	const directory = modelsDirectory();
	const files = await listModelFiles(directory, hash);
	let free: number | null = null;
	try { free = freeSpace(directory); } catch { try { free = freeSpace(`${directory}/..`); } catch { free = null; } }
	return {
		catalog: MODEL_CATALOG.map(model => ({
			id: model.id, name: model.name, license: model.license, licenseUrl: model.licenseUrl, minRamBytes: model.minRamBytes, size: totalSize(model),
			installed: model.files.every(file => files.some(entry => entry.name === file.name && entry.size === file.size && (entry.sha256 === null || entry.sha256 === file.sha256)))
		})),
		files,
		download: downloads?.status() ?? null,
		freeBytes: free,
		selected: readEngineSettings(db).localModel
	};
}
