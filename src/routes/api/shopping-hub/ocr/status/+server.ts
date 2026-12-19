import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { ocrStatus } from '#lib/server/ocrEngine';
import { pdfTextAvailable } from '#lib/server/pdfText';

// Whether receipt OCR can run in this installation. The UI hides the scan
// button when it cannot. `pdf` tells whether PDF e-receipts can be read; `email`
// that saved e-mails (.eml) and HTML e-receipts can (always: plain local code). No paths or system details beyond the version line.
export const GET: RequestHandler = async (event) => {
	const { error } = authGuard(event);
	if (error) return error;
	const [status, pdf] = await Promise.all([ocrStatus(), pdfTextAvailable()]);
	return Response.json({ ...status, pdf, email: true });
};
