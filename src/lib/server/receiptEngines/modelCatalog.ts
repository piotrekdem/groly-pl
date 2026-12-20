// Models the admin can download for the local receipt engine (engine 2). Only these
// addresses are ever downloaded from, only after the admin clicks, and every file is
// checked against its size and SHA-256 before it is used. Licences checked when the
// entries were added: Qwen3-VL is Apache-2.0 (commercial use allowed).
export type CatalogFile = { role: 'model' | 'mmproj'; name: string; url: string; size: number; sha256: string };
export type CatalogModel = {
	id: string;
	name: string;
	license: string;
	licenseUrl: string;
	/** Memory the server needs with the model loaded (llama-server, the app, the OS). */
	minRamBytes: number;
	files: [CatalogFile, CatalogFile];
};

const GB = 1024 ** 3;
const hf = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/main/${file}`;

export const MODEL_CATALOG: CatalogModel[] = [
	{
		id: 'qwen3-vl-4b-instruct-q4km',
		name: 'Qwen3-VL 4B Instruct (Q4_K_M)',
		license: 'Apache-2.0',
		licenseUrl: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF',
		minRamBytes: 6 * GB,
		files: [
			{ role: 'model', name: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf', url: hf('Qwen/Qwen3-VL-4B-Instruct-GGUF', 'Qwen3VL-4B-Instruct-Q4_K_M.gguf'),
				size: 2_497_281_664, sha256: '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a' },
			{ role: 'mmproj', name: 'mmproj-Qwen3VL-4B-Instruct-F16.gguf', url: hf('Qwen/Qwen3-VL-4B-Instruct-GGUF', 'mmproj-Qwen3VL-4B-Instruct-F16.gguf'),
				size: 836_180_256, sha256: '256f3a43bd4205ffef48d6b92715e1e70b5b0e9aef06522584967513a9985331' }
		]
	},
	{
		id: 'qwen3-vl-2b-instruct-q4km',
		name: 'Qwen3-VL 2B Instruct (Q4_K_M)',
		license: 'Apache-2.0',
		licenseUrl: 'https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF',
		minRamBytes: 4 * GB,
		files: [
			{ role: 'model', name: 'Qwen3VL-2B-Instruct-Q4_K_M.gguf', url: hf('Qwen/Qwen3-VL-2B-Instruct-GGUF', 'Qwen3VL-2B-Instruct-Q4_K_M.gguf'),
				size: 1_107_409_952, sha256: '089d75c52f4b7ffc56ba998ffc50aae89fcafc755f9e7208aacca281dca6c2ae' },
			{ role: 'mmproj', name: 'mmproj-Qwen3VL-2B-Instruct-F16.gguf', url: hf('Qwen/Qwen3-VL-2B-Instruct-GGUF', 'mmproj-Qwen3VL-2B-Instruct-F16.gguf'),
				size: 819_394_848, sha256: 'c3d5afbef5287953acd57b4043d2269456e5761a4eaccb3b71b062996970aea5' }
		]
	}
];

/** The recommended model: the first entry. */
export const DEFAULT_MODEL_ID = MODEL_CATALOG[0].id;

export function catalogModel(id: string): CatalogModel | null {
	return MODEL_CATALOG.find(model => model.id === id) ?? null;
}

/** The catalog file with this name and checksum, if any (a manual copy of a catalog file counts as verified). */
export function catalogFileBySha(sha256: string): { model: CatalogModel; file: CatalogFile } | null {
	for (const model of MODEL_CATALOG) for (const file of model.files) if (file.sha256 === sha256) return { model, file };
	return null;
}

export const totalSize = (model: CatalogModel) => model.files.reduce((sum, file) => sum + file.size, 0);
