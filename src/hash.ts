import crypto from 'node:crypto';
import type { ObraaConfig } from './config.js';

export const rewriteToInternalS3 = (url: string, config: ObraaConfig): string | null => {
	if (!config.publicS3BaseUrl || !config.internalS3BaseUrl) return null;
	if (url.startsWith(config.publicS3BaseUrl)) {
		return `${config.internalS3BaseUrl}${url.slice(config.publicS3BaseUrl.length)}`;
	}
	return null;
};

const streamSha256 = async (
	url: string,
	timeoutMs: number,
	maxBytes: number,
): Promise<string | null> => {
	const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
	if (!res.ok || !res.body) return null;

	const contentLength = Number(res.headers.get('content-length') ?? 0);
	if (contentLength > maxBytes) {
		throw new Error(`PDF exceeds MAX_PDF_BYTES (${contentLength} > ${maxBytes})`);
	}

	const hash = crypto.createHash('sha256');
	let total = 0;
	for await (const chunk of res.body) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		total += buf.length;
		if (total > maxBytes) {
			throw new Error(`PDF stream exceeded MAX_PDF_BYTES (${maxBytes})`);
		}
		hash.update(buf);
	}
	return total > 0 ? hash.digest('hex') : null;
};

/**
 * Computes the exact SHA-256 of a published PDF export by streaming it locally.
 * Never fabricates a hash; returns null if the PDF cannot be downloaded.
 */
export const computePdfSha256 = async (
	pdfUrl: string,
	config: ObraaConfig,
): Promise<string | null> => {
	const internalUrl = rewriteToInternalS3(pdfUrl, config);
	if (internalUrl) {
		try {
			const h = await streamSha256(internalUrl, config.pdfTimeoutMs, config.maxPdfBytes);
			if (h) return h;
		} catch (err: any) {
			console.warn(
				`[pubpub-obraa] Internal S3 PDF fetch failed (${err?.message || err}), falling back to public URL`,
			);
		}
	}
	try {
		return await streamSha256(pdfUrl, config.pdfTimeoutMs, config.maxPdfBytes);
	} catch (err: any) {
		console.warn(`[pubpub-obraa] PDF SHA-256 skipped for ${pdfUrl}: ${err?.message || err}`);
		return null;
	}
};
