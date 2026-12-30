export type AiDisclosure = 'none' | 'editorial_assist' | 'computational_tool' | 'synthetic';

export type ObraaConfig = {
	databaseUrl: string;
	apiUrl: string;
	apiToken: string;
	baseDomain: string;
	tdmReservation: boolean;
	syncCollections: boolean;
	aiDisclosure: AiDisclosure;
	timeoutMs: number;
	pollIntervalSeconds: number;
	stateFile: string;
	publicS3BaseUrl: string | null;
	internalS3BaseUrl: string | null;
	healthPort: number;
	maxPdfBytes: number;
	pdfTimeoutMs: number;
};

const requireEnv = (name: string): string => {
	const val = process.env[name]?.trim();
	if (!val) throw new Error(`Missing required environment variable: ${name}`);
	return val;
};

const parseBool = (val: string | undefined, defaultVal: boolean): boolean => {
	if (val === undefined || val.trim() === '') return defaultVal;
	return ['1', 'true', 'yes', 'on'].includes(val.trim().toLowerCase());
};

const VALID_DISCLOSURES: AiDisclosure[] = [
	'none',
	'editorial_assist',
	'computational_tool',
	'synthetic',
];

export const maskToken = (token: string): string => {
	if (token.length <= 12) return '***';
	return `${token.slice(0, 11)}***${token.slice(-4)}`;
};

export const loadConfig = (): ObraaConfig => {
	const databaseUrl = requireEnv('DATABASE_URL');
	const apiToken = requireEnv('OBRAA_API_TOKEN');
	const baseDomain = requireEnv('BASE_DOMAIN')
		.toLowerCase()
		.replace(/^https?:\/\//, '')
		.replace(/\/+$/, '');
	const apiUrl = (process.env.OBRAA_API_URL?.trim() || 'https://dx.obraa.org').replace(/\/+$/, '');
	const tdmReservation = parseBool(process.env.OBRAA_TDM_RESERVATION, true);
	const syncCollections = parseBool(process.env.OBRAA_SYNC_COLLECTIONS, false);

	const rawDisclosure = (process.env.OBRAA_AI_DISCLOSURE?.trim() || 'none') as AiDisclosure;
	const aiDisclosure: AiDisclosure = VALID_DISCLOSURES.includes(rawDisclosure)
		? rawDisclosure
		: 'none';

	const timeoutMs = Math.min(30_000, Math.max(1_000, Number(process.env.OBRAA_TIMEOUT_MS ?? 6000)));
	const pollIntervalSeconds = Math.max(10, Number(process.env.OBRAA_POLL_INTERVAL_SECONDS ?? 60));
	const stateFile = process.env.OBRAA_STATE_FILE?.trim() || '/data/state.json';
	const publicS3BaseUrl = process.env.PUBLIC_S3_BASE_URL?.trim().replace(/\/+$/, '') || null;
	const internalS3BaseUrl = process.env.INTERNAL_S3_BASE_URL?.trim().replace(/\/+$/, '') || null;
	const healthPort = Number(process.env.HEALTH_PORT ?? 8081);
	const maxPdfBytes = Number(process.env.MAX_PDF_BYTES ?? 200 * 1024 * 1024);
	const pdfTimeoutMs = Number(process.env.PDF_TIMEOUT_MS ?? 15_000);

	return {
		databaseUrl,
		apiUrl,
		apiToken,
		baseDomain,
		tdmReservation,
		syncCollections,
		aiDisclosure,
		timeoutMs,
		pollIntervalSeconds,
		stateFile,
		publicS3BaseUrl,
		internalS3BaseUrl,
		healthPort,
		maxPdfBytes,
		pdfTimeoutMs,
	};
};
