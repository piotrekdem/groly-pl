// How adapters turn network errors and HTTP statuses into engine failure codes.
// Codes only: an error never carries a URL query, a header or a key.
import { EngineNetworkError, type EngineResponse } from './network';
import { EngineFailure } from './types';

export function failureOf(error: unknown): EngineFailure {
	if (error instanceof EngineFailure) return error;
	if (error instanceof EngineNetworkError) {
		if (error.code === 'timeout' || error.code === 'connect_timeout' || error.code === 'aborted') return new EngineFailure('timeout', error.code);
		if (error.code === 'not_json' || error.code === 'response_too_large') return new EngineFailure('invalid_answer', error.code);
		return new EngineFailure('network', error.code);
	}
	return new EngineFailure('failed');
}

export function statusFailure(response: EngineResponse): EngineFailure {
	if (response.status === 401 || response.status === 403) return new EngineFailure('refused', String(response.status));
	if (response.status === 429) return new EngineFailure('rate_limited');
	// An external service out of capacity for a moment (Gemini "model overloaded", Azure 503):
	// not the local model's queue, which answers 'busy'.
	if (response.status === 503 || response.status === 529) return new EngineFailure('overloaded', String(response.status));
	return new EngineFailure('failed', String(response.status));
}
