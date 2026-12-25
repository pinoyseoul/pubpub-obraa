import http from 'node:http';

import { loadConfig, maskToken } from './config.js';
import { PubPubReadDb } from './db.js';
import { StateStore } from './state.js';
import { runSyncCycle } from './sync.js';

const config = loadConfig();
const db = new PubPubReadDb(config.databaseUrl);
const state = new StateStore(config.stateFile);

let syncTimer: ReturnType<typeof setInterval> | null = null;
let syncRunning = false;
let consecutiveErrors = 0;
let lastSuccessAt: string | null = null;

const healthServer = http.createServer(async (req, res) => {
	if (req.url === '/healthz') {
		const dbOk = await db.ping().catch(() => false);
		res.writeHead(dbOk ? 200 : 503, { 'content-type': 'application/json' });
		res.end(
			JSON.stringify({
				ok: dbOk,
				trackedPids: state.count(),
				lastSuccessAt,
				consecutiveErrors,
			}),
		);
		return;
	}
	res.writeHead(404);
	res.end();
});

const tick = async () => {
	if (syncRunning) return;
	syncRunning = true;
	try {
		const summary = await runSyncCycle(db, state, config);
		lastSuccessAt = new Date().toISOString();
		if (consecutiveErrors > 0) {
			console.log('[pubpub-obraa] Sync recovered.');
			consecutiveErrors = 0;
		}
		if (summary.pubsSynced > 0 || summary.collectionsSynced > 0 || summary.tombstoned > 0) {
			console.log('[pubpub-obraa] Cycle summary:', JSON.stringify(summary));
		}
	} catch (err: any) {
		consecutiveErrors += 1;
		if (consecutiveErrors <= 3 || consecutiveErrors % 10 === 0) {
			console.error(
				`[pubpub-obraa] Sync error (attempt ${consecutiveErrors}, will retry):`,
				err?.message || err,
			);
		}
	} finally {
		syncRunning = false;
	}
};

healthServer.listen(config.healthPort, () => {
	console.log(
		`[pubpub-obraa] Started (api=${config.apiUrl}, token=${maskToken(config.apiToken)}, poll=${config.pollIntervalSeconds}s, health=:${config.healthPort}/healthz)`,
	);
	void tick();
	syncTimer = setInterval(() => void tick(), config.pollIntervalSeconds * 1000);
});

const shutdown = async (signal: string) => {
	console.log(`[pubpub-obraa] Received ${signal}, draining in-flight sync...`);
	if (syncTimer) clearInterval(syncTimer);
	const deadline = Date.now() + 10_000;
	while (syncRunning && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 200));
	}
	healthServer.close(async () => {
		await db.close();
		process.exit(0);
	});
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
