import { loadConfig, maskToken } from './config.js';
import { PubPubReadDb } from './db.js';
import { checkWhoami, tombstoneObraaRecord } from './obraa.js';
import { StateStore } from './state.js';
import { normalizePid, runSyncCycle } from './sync.js';

const args = process.argv.slice(2);
const hasFlag = (flag: string) => args.includes(flag);
const getFlagValue = (flag: string): string | undefined => {
	const idx = args.indexOf(flag);
	return idx !== -1 ? args[idx + 1] : undefined;
};

const main = async () => {
	const config = loadConfig();
	const db = new PubPubReadDb(config.databaseUrl);
	const state = new StateStore(config.stateFile);

	try {
		if (hasFlag('--check')) {
			const dbOk = await db.ping().catch(() => false);
			const whoami = await checkWhoami(config);
			console.log(
				JSON.stringify(
					{
						dbOk,
						obraaOk: whoami.ok,
						obraaStatus: whoami.status,
						partner: whoami.ok ? whoami.body : undefined,
						error: whoami.ok ? undefined : whoami.error,
						apiUrl: config.apiUrl,
						token: maskToken(config.apiToken),
						trackedPids: state.count(),
					},
					null,
					2,
				),
			);
			process.exitCode = dbOk && whoami.ok ? 0 : 1;
			return;
		}

		if (hasFlag('--backfill')) {
			const dryRun = hasFlag('--dry-run');
			const limit = getFlagValue('--limit') ? Number(getFlagValue('--limit')) : undefined;
			const delayMs = Number(getFlagValue('--delay-ms') ?? 600);
			const summary = await runSyncCycle(db, state, config, {
				dryRun,
				limit,
				delayMs,
				reconcileTombstones: false,
			});
			console.log(JSON.stringify({ dryRun, ...summary }, null, 2));
			return;
		}

		if (hasFlag('--reconcile-tombstones')) {
			const dryRun = hasFlag('--dry-run');
			const summary = await runSyncCycle(db, state, config, {
				dryRun,
				reconcileTombstones: true,
				immediateTombstone: true,
			});
			console.log(JSON.stringify({ dryRun, tombstoned: summary.tombstoned, failed: summary.failed }, null, 2));
			return;
		}

		const tombstonePid = getFlagValue('--tombstone');
		if (tombstonePid) {
			const normalized = normalizePid(tombstonePid);
			if (!normalized) {
				throw new Error(`Unsupported or invalid PID: ${tombstonePid}`);
			}
			const reason = getFlagValue('--reason') || 'Withdrawn by repository administrator.';
			const dryRun = hasFlag('--dry-run');
			const res = await tombstoneObraaRecord(normalized, reason, config, dryRun);
			if (res.ok && !dryRun) {
				state.delete(normalized);
				state.save();
			}
			console.log(JSON.stringify({ pid: normalized, dryRun, ...res }, null, 2));
			process.exitCode = res.ok ? 0 : 1;
			return;
		}

		console.log(`Usage:
  node dist/src/cli.js --check
  node dist/src/cli.js --backfill [--dry-run] [--limit 100] [--delay-ms 600]
  node dist/src/cli.js --reconcile-tombstones [--dry-run]
  node dist/src/cli.js --tombstone <PID> [--reason "..."] [--dry-run]`);
	} finally {
		await db.close();
	}
};

main().catch((err) => {
	console.error('[pubpub-obraa-cli] Error:', err?.message || err);
	process.exit(1);
});
