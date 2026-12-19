import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { ocrStatus } from '#lib/server/ocrEngine';

// Whether receipt OCR can run in this installation. The UI hides the scan
// button when it cannot. No paths or system details beyond the version line.
export const GET: RequestHandler = async (event) => {
	const { error } = authGuard(event);
	if (error) return error;
	const status = await ocrStatus();
	return Response.json(status);
};
