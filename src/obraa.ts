import { maskToken, type ObraaConfig } from './config.js';

export type ObraaApiResult = {
	ok: boolean;
	status: number;
	body?: any;
	error?: string;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const requestWithRetry = async (
	url: string,
	init: RequestInit,
	timeoutMs: number,
): Promise<ObraaApiResult> => {
	let lastErr = '';
	let lastStatus = 0;

	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
			lastStatus = res.status;
			const text = await res.text();
			let body: any = text;
			try {
				body = text ? JSON.parse(text) : undefined;
			} catch {
				// keep raw text
			}
			if (res.ok) {
				return { ok: true, status: res.status, body };
			}
			// Retry only on 429 or 5xx, honoring Retry-After when present
			if (res.status === 429 || res.status >= 500) {
				lastErr = typeof body === 'string' ? body.slice(0, 200) : JSON.stringify(body).slice(0, 200);
				if (attempt < 2) {
					const retryAfterHeader = res.headers.get('retry-after');
					const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
					const waitMs =
						Number.isFinite(retryAfterSec) && retryAfterSec > 0
							? Math.min(15_000, retryAfterSec * 1000)
							: attempt === 0
								? 800
								: 2000;
					await sleep(waitMs);
				}
				continue;
			}
			return {
				ok: false,
				status: res.status,
				body,
				error: typeof body === 'string' ? body.slice(0, 200) : JSON.stringify(body).slice(0, 200),
			};
		} catch (err: any) {
			lastErr = err?.message || String(err);
			if (attempt < 2) {
				await sleep(attempt === 0 ? 800 : 2000);
			}
		}
	}

	return { ok: false, status: lastStatus, error: lastErr || 'Request failed after retries' };
};

export const checkWhoami = async (config: ObraaConfig): Promise<ObraaApiResult> => {
	return requestWithRetry(
		`${config.apiUrl}/api/partner/whoami`,
		{
			method: 'GET',
			headers: {
				authorization: `Bearer ${config.apiToken}`,
				accept: 'application/json',
			},
		},
		config.timeoutMs,
	);
};

export const upsertObraaRecord = async (
	payload: Record<string, any>,
	config: ObraaConfig,
	dryRun = false,
): Promise<ObraaApiResult> => {
	if (dryRun) {
		return { ok: true, status: 200, body: { dryRun: true, pid: payload.pid } };
	}

	const url = `${config.apiUrl}/api/link/upsert`;
	const headers = {
		authorization: `Bearer ${config.apiToken}`,
		'content-type': 'application/json',
		accept: 'application/json',
	};

	const res = await requestWithRetry(
		url,
		{ method: 'POST', headers, body: JSON.stringify(payload) },
		config.timeoutMs,
	);

	// Exact dataverse-obraa parity: retry without sha256 on 409 IMMUTABLE_INITIAL_FINGERPRINT
	if (
		!res.ok &&
		res.status === 409 &&
		payload.sha256 &&
		String(res.error || '').includes('IMMUTABLE_INITIAL_FINGERPRINT')
	) {
		const { sha256: _, ...withoutSha } = payload;
		console.warn(
			`[pubpub-obraa] ${payload.pid}: 409 IMMUTABLE_INITIAL_FINGERPRINT, retrying metadata upsert without sha256`,
		);
		return requestWithRetry(
			url,
			{ method: 'POST', headers, body: JSON.stringify(withoutSha) },
			config.timeoutMs,
		);
	}

	if (
		!res.ok &&
		res.status === 409 &&
		String(res.error || '').includes('DUPLICATE_FINGERPRINT')
	) {
		console.warn(
			`[pubpub-obraa] ${payload.pid}: 409 DUPLICATE_FINGERPRINT (already sealed under existing ARK); treating as preserved`,
		);
		return { ok: true, status: 409, body: res.body };
	}

	if (!res.ok) {
		console.warn(
			`[pubpub-obraa] Upsert failed for ${payload.pid} (status=${res.status}, token=${maskToken(config.apiToken)}): ${res.error}`,
		);
	}
	return res;
};

export const tombstoneObraaRecord = async (
	pid: string,
	reason: string,
	config: ObraaConfig,
	dryRun = false,
): Promise<ObraaApiResult> => {
	if (dryRun) {
		return { ok: true, status: 200, body: { dryRun: true, tombstone: pid } };
	}

	const res = await requestWithRetry(
		`${config.apiUrl}/api/link/tombstone`,
		{
			method: 'POST',
			headers: {
				authorization: `Bearer ${config.apiToken}`,
				'content-type': 'application/json',
				accept: 'application/json',
			},
			body: JSON.stringify({ pid, reason }),
		},
		config.timeoutMs,
	);

	if (!res.ok) {
		console.warn(
			`[pubpub-obraa] Tombstone failed for ${pid} (status=${res.status}, token=${maskToken(config.apiToken)}): ${res.error}`,
		);
	}
	return res;
};
