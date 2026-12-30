import crypto from 'node:crypto';
import type { ObraaConfig } from './config.js';
import type { AuthorRow, PubPubReadDb } from './db.js';
import { computePdfSha256 } from './hash.js';
import { tombstoneObraaRecord, upsertObraaRecord } from './obraa.js';
import type { StateStore } from './state.js';

export type SyncSummary = {
	pubsChecked: number;
	pubsSynced: number;
	collectionsChecked: number;
	collectionsSynced: number;
	unchanged: number;
	skipped: number;
	tombstoned: number;
	failed: number;
};

export const normalizePid = (raw: string): string | null => {
	let clean = raw
		.trim()
		.replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, '')
		.replace(/^doi:\s*/i, '')
		.replace(/^(https?:\/\/)?n2t\.net\//i, '')
		.trim();
	if (/^ark:\//i.test(clean)) {
		clean = `ark:${clean.slice(5)}`;
	}
	// OBRAA resolves DOIs, ARKs, and Handles — skip perma: or unsupported schemes
	if (/^perma:/i.test(clean)) return null;
	if (/^(ark:\d+\/|10\.\d{4,9}\/|hdl:)/i.test(clean)) {
		return clean.startsWith('ark:') || clean.startsWith('ARK:') ? clean.toLowerCase() : clean;
	}
	return null;
};

export const isPrivateOrLocalHost = (hostname: string): boolean => {
	const h = hostname.toLowerCase();
	if (
		h === 'localhost' ||
		h.endsWith('.local') ||
		h.endsWith('.internal') ||
		h === '127.0.0.1' ||
		h === '::1'
	) {
		return true;
	}
	if (/^10\./.test(h) || /^192\.168\./.test(h)) return true;
	if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
	return false;
};

export const mapResourceType = (collectionKind?: string | null): string => {
	if (collectionKind === 'book') return 'BookChapter';
	if (collectionKind === 'conference') return 'ConferencePaper';
	return 'JournalArticle';
};

export const mapCollectionResourceType = (collectionKind?: string | null): string => {
	switch ((collectionKind || '').trim().toLowerCase()) {
		case 'book':
			return 'Book';
		case 'conference':
			return 'ConferenceProceeding';
		case 'issue':
			return 'Journal';
		default:
			return 'Collection';
	}
};

export const mapLicenseKind = (
	kind?: string | null,
): { license: string; rightsStatus: 'open_license' | 'public_domain' | 'all_rights_reserved' } => {
	switch ((kind || '').toLowerCase()) {
		case 'copyright':
			return { license: 'All Rights Reserved', rightsStatus: 'all_rights_reserved' };
		case 'cc-0':
			return { license: 'CC0-1.0', rightsStatus: 'public_domain' };
		case 'cc-by-nc':
			return { license: 'CC-BY-NC-4.0', rightsStatus: 'open_license' };
		case 'cc-by-nd':
			return { license: 'CC-BY-ND-4.0', rightsStatus: 'open_license' };
		case 'cc-by-nc-nd':
			return { license: 'CC-BY-NC-ND-4.0', rightsStatus: 'open_license' };
		case 'cc-by-sa':
			return { license: 'CC-BY-SA-4.0', rightsStatus: 'open_license' };
		case 'cc-by-nc-sa':
			return { license: 'CC-BY-NC-SA-4.0', rightsStatus: 'open_license' };
		case 'cc-by':
		default:
			return { license: 'CC-BY-4.0', rightsStatus: 'open_license' };
	}
};

export const normalizeOrcid = (raw?: string | null): string | null => {
	if (!raw) return null;
	const match = raw.match(/(\d{4}-\d{4}-\d{4}-\d{3}[0-9X])/i);
	return match ? match[1].toUpperCase() : null;
};

const extractAuthors = (rows: AuthorRow[]) => {
	const creators: string[] = [];
	let creatorOrcid: string | null = null;
	for (const r of rows) {
		const name = r.name?.trim();
		if (name) creators.push(name);
		if (!creatorOrcid) {
			const orcid = normalizeOrcid(r.orcid);
			if (orcid) creatorOrcid = orcid;
		}
	}
	return { creators, creatorOrcid };
};

const stripHtml = (s?: string | null): string | null => {
	if (!s) return null;
	const clean = s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
	return clean || null;
};

const hashPayload = (payload: Record<string, any>): string =>
	crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const runSyncCycle = async (
	db: PubPubReadDb,
	state: StateStore,
	config: ObraaConfig,
	options: {
		dryRun?: boolean;
		limit?: number;
		delayMs?: number;
		reconcileTombstones?: boolean;
		immediateTombstone?: boolean;
	} = {},
): Promise<SyncSummary> => {
	const dryRun = options.dryRun ?? false;
	const delayMs = options.delayMs ?? 0;
	const reconcileTombstones = options.reconcileTombstones ?? true;
	const immediateTombstone = options.immediateTombstone ?? false;

	const summary: SyncSummary = {
		pubsChecked: 0,
		pubsSynced: 0,
		collectionsChecked: 0,
		collectionsSynced: 0,
		unchanged: 0,
		skipped: 0,
		tombstoned: 0,
		failed: 0,
	};

	const activePids = new Set<string>();

	const pubs = await db.listSyncablePubs(options.limit);
	summary.pubsChecked = pubs.length;

	for (const pub of pubs) {
		const pid = normalizePid(pub.doi);
		const host = pub.domain || `${pub.subdomain}.${config.baseDomain}`;
		if (!pid || isPrivateOrLocalHost(host)) {
			summary.skipped += 1;
			continue;
		}
		activePids.add(pid);

		const [authors, primaryCol, pdfExport] = await Promise.all([
			db.getPubAuthors(pub.id),
			db.getPrimaryCollection(pub.id),
			db.getLatestPdfExport(pub.id),
		]);
		const licenseKind = await db.getLicenseKind(pub.id, primaryCol?.id ?? null, pub.communityId);
		const { license, rightsStatus } = mapLicenseKind(licenseKind);

		const prev = state.get(pid);
		let sha256: string | null = prev?.lastSha256 ?? null;

		// Safeguard #2 + self-healing retry: re-stream PDF if export changed OR previous hash attempt failed
		const exportChanged =
			Boolean(pdfExport) &&
			(pdfExport!.url !== prev?.lastExportUrl ||
				pdfExport!.historyKey !== prev?.lastExportHistoryKey ||
				!prev?.lastSha256);

		if (exportChanged && pdfExport) {
			sha256 = await computePdfSha256(pdfExport.url, config);
		} else if (!pdfExport) {
			sha256 = null;
		}

		const { creators, creatorOrcid } = extractAuthors(authors);
		const publishedDate = pub.customPublishedAt || pub.createdAt;
		const releaseDate = new Date(publishedDate).toISOString().slice(0, 10);
		const publisher = (pub.publishAs || pub.communityTitle || host).trim();
		const publishedIn = (primaryCol?.title || pub.citeAs || pub.communityTitle || publisher).trim();
		const desc = stripHtml(pub.description);

		const primaryColPid = primaryCol?.doi ? normalizePid(primaryCol.doi) : null;
		const payload: Record<string, any> = {
			pid,
			url: `https://${host}/pub/${pub.slug}`,
			title: pub.title || 'Untitled Pub',
			...(creators.length > 0 && { creators }),
			...(creatorOrcid && { creator_orcid: creatorOrcid }),
			...(desc && { description: desc }),
			release_date: releaseDate,
			resource_type: mapResourceType(primaryCol?.kind),
			shoulder: 'p1',
			publisher,
			published_in: publishedIn,
			rights_holder: publisher,
			rights_status: rightsStatus,
			license,
			tdm_reservation: config.tdmReservation,
			ai_disclosure: config.aiDisclosure,
			version: Math.max(1, Number(pub.releaseCount) || 1),
			source_platform: 'pubpub',
			...(primaryColPid && primaryColPid !== pid && {
				related_pids: [
					{
						scheme: primaryColPid.startsWith('ark:') ? 'ark' : (primaryColPid.startsWith('hdl:') ? 'handle' : 'doi'),
						identifier: primaryColPid,
						relation: 'isPartOf',
					},
				],
			}),
			...(sha256 && { sha256 }),
		};

		const pHash = hashPayload(payload);
		if (prev && prev.payloadHash === pHash) {
			prev.missingPolls = 0;
			summary.unchanged += 1;
			continue;
		}

		const res = await upsertObraaRecord(payload, config, dryRun);
		if (res.ok) {
			summary.pubsSynced += 1;
			if (!dryRun) {
				state.set(pid, {
					kind: 'pub',
					id: pub.id,
					payloadHash: pHash,
					// Only cache export URL/historyKey when SHA-256 succeeded so transient failures self-heal next poll
					lastExportUrl: sha256 ? (pdfExport?.url ?? null) : null,
					lastExportHistoryKey: sha256 ? (pdfExport?.historyKey ?? null) : null,
					lastSha256: sha256,
					missingPolls: 0,
					syncedAt: new Date().toISOString(),
				});
			}
			console.log(
				`[pubpub-obraa] ${dryRun ? '[dry-run] ' : ''}Synced Pub ${pub.slug} (${pid}, v${payload.version}, sha256=${sha256 ? 'yes' : 'none'})`,
			);
		} else {
			summary.failed += 1;
		}
		if (delayMs > 0) await sleep(delayMs);
	}

	if (config.syncCollections) {
		const collections = await db.listSyncableCollections(options.limit);
		summary.collectionsChecked = collections.length;

		for (const col of collections) {
			const pid = normalizePid(col.doi);
			const host = col.domain || `${col.subdomain}.${config.baseDomain}`;
			if (!pid || isPrivateOrLocalHost(host)) {
				summary.skipped += 1;
				continue;
			}
			activePids.add(pid);

			const prev = state.get(pid);
			const [authors, licenseKind] = await Promise.all([
				db.getCollectionAuthors(col.id),
				db.getLicenseKind(null, col.id, col.communityId),
			]);
			const { license, rightsStatus } = mapLicenseKind(licenseKind);
			const { creators, creatorOrcid } = extractAuthors(authors);
			const releaseDate = new Date(col.createdAt).toISOString().slice(0, 10);
			const publisher = (col.publishAs || col.communityTitle || host).trim();
			const desc = stripHtml(col.description);

			const payload: Record<string, any> = {
				pid,
				url: `https://${host}/${col.slug}`,
				title: col.title || 'Untitled Collection',
				...(creators.length > 0 && { creators }),
				...(creatorOrcid && { creator_orcid: creatorOrcid }),
				...(desc && { description: desc }),
				release_date: releaseDate,
				resource_type: mapCollectionResourceType(col.kind),
				shoulder: 'p1',
				publisher,
				published_in: (col.citeAs || col.communityTitle || publisher).trim(),
				rights_holder: publisher,
				rights_status: rightsStatus,
				license,
				tdm_reservation: config.tdmReservation,
				ai_disclosure: config.aiDisclosure,
				version: 1,
				source_platform: 'pubpub',
			};

			const pHash = hashPayload(payload);
			if (prev && prev.payloadHash === pHash) {
				prev.missingPolls = 0;
				summary.unchanged += 1;
				continue;
			}

			const res = await upsertObraaRecord(payload, config, dryRun);
			if (res.ok) {
				summary.collectionsSynced += 1;
				if (!dryRun) {
					state.set(pid, {
						kind: 'collection',
						id: col.id,
						payloadHash: pHash,
						missingPolls: 0,
						syncedAt: new Date().toISOString(),
					});
				}
				console.log(`[pubpub-obraa] ${dryRun ? '[dry-run] ' : ''}Synced Collection ${col.slug} (${pid})`);
			} else {
				summary.failed += 1;
			}
			if (delayMs > 0) await sleep(delayMs);
		}
	} else if (!dryRun) {
		// Prune previously tracked collection entries from local state without sending HTTP 410 tombstones
		for (const [pid, entry] of state.allEntries()) {
			if (entry.kind === 'collection') {
				state.delete(pid);
			}
		}
	}

	// Safeguard #1: Protect against accidental permanent HTTP 410 tombstones
	// - Skip tombstoning if --limit was used or if live queries returned 0 rows while state is non-empty
	// - Require 2 consecutive missing polls AND direct SELECT verification by ID
	if (reconcileTombstones && !options.limit && activePids.size > 0) {
		for (const [pid, entry] of state.allEntries()) {
			if (activePids.has(pid)) continue;
			if (!config.syncCollections && entry.kind === 'collection') continue;

			entry.missingPolls = (entry.missingPolls || 0) + 1;
			if (!immediateTombstone && entry.missingPolls < 2) {
				console.log(
					`[pubpub-obraa] ${pid} missing on poll 1/2; waiting for second consecutive poll before tombstoning`,
				);
				continue;
			}

			const confirmedRemoved = await db.isWorkConfirmedRemoved(entry.kind, entry.id);
			if (!confirmedRemoved) {
				entry.missingPolls = 0;
				continue;
			}

			const res = await tombstoneObraaRecord(
				pid,
				'Withdrawn or unpublished in source PubPub repository.',
				config,
				dryRun,
			);
			if (res.ok) {
				summary.tombstoned += 1;
				if (!dryRun) {
					state.delete(pid);
				}
				console.log(`[pubpub-obraa] ${dryRun ? '[dry-run] ' : ''}Tombstoned ${pid}`);
			} else {
				summary.failed += 1;
			}
		}
	}

	if (!dryRun) {
		state.save();
	}

	return summary;
};
