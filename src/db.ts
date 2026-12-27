import pg from 'pg';

const { Pool } = pg;

export type SyncablePub = {
	id: string;
	communityId: string;
	slug: string;
	title: string;
	description: string | null;
	doi: string;
	customPublishedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
	releaseCount: number;
	subdomain: string;
	domain: string | null;
	communityTitle: string | null;
	publishAs: string | null;
	citeAs: string | null;
};

export type SyncableCollection = {
	id: string;
	communityId: string;
	slug: string;
	title: string;
	kind: string;
	doi: string;
	description: string | null;
	createdAt: Date;
	updatedAt: Date;
	subdomain: string;
	domain: string | null;
	communityTitle: string | null;
	publishAs: string | null;
	citeAs: string | null;
};

export type PdfExportRow = {
	url: string;
	historyKey: number;
};

export type AuthorRow = {
	name: string | null;
	orcid: string | null;
};

export type PrimaryCollectionRow = {
	id: string;
	title: string | null;
	kind: string | null;
	doi: string | null;
};

export class PubPubReadDb {
	private pool: pg.Pool;

	constructor(databaseUrl: string) {
		this.pool = new Pool({
			connectionString: databaseUrl,
			max: 8,
			idleTimeoutMillis: 30_000,
			connectionTimeoutMillis: 5_000,
		});
		this.pool.on('error', (err) => {
			console.error('[pubpub-obraa] Idle PostgreSQL client error (will reconnect):', err.message);
		});
	}

	async ping(): Promise<boolean> {
		const res = await this.pool.query('SELECT 1 AS ok');
		return res.rows[0]?.ok === 1;
	}

	async listSyncablePubs(limit?: number): Promise<SyncablePub[]> {
		const sql = `
			SELECT p.id, p."communityId", p.slug, p.title, p.description, p.doi,
			       p."customPublishedAt", p."createdAt", p."updatedAt",
			       (SELECT COUNT(*)::int FROM "Releases" r WHERE r."pubId" = p.id) AS "releaseCount",
			       c.subdomain, c.domain, c.title AS "communityTitle", c."publishAs", c."citeAs"
			FROM "Pubs" p
			JOIN "Communities" c ON c.id = p."communityId"
			WHERE p.doi IS NOT NULL AND TRIM(p.doi) <> ''
			  AND EXISTS (SELECT 1 FROM "Releases" r WHERE r."pubId" = p.id)
			ORDER BY p."updatedAt" DESC
			${limit ? 'LIMIT $1' : ''}
		`;
		const res = await this.pool.query(sql, limit ? [limit] : []);
		return res.rows;
	}

	async listSyncableCollections(limit?: number): Promise<SyncableCollection[]> {
		const sql = `
			SELECT col.id, col."communityId", col.slug, col.title, col.kind,
			       COALESCE(NULLIF(TRIM(col.doi), ''), NULLIF(TRIM(col.metadata->>'doi'), '')) AS doi,
			       NULLIF(TRIM(col.metadata->>'description'), '') AS description,
			       col."createdAt", col."updatedAt",
			       c.subdomain, c.domain, c.title AS "communityTitle", c."publishAs", c."citeAs"
			FROM "Collections" col
			JOIN "Communities" c ON c.id = col."communityId"
			WHERE col."isPublic" = true
			  AND col.kind <> 'tag'
			  AND (
			    (col.doi IS NOT NULL AND TRIM(col.doi) <> '')
			    OR (col.metadata->>'doi' IS NOT NULL AND TRIM(col.metadata->>'doi') <> '')
			  )
			ORDER BY col."updatedAt" DESC
			${limit ? 'LIMIT $1' : ''}
		`;
		const res = await this.pool.query(sql, limit ? [limit] : []);
		return res.rows;
	}

	async getLatestPdfExport(pubId: string): Promise<PdfExportRow | null> {
		const res = await this.pool.query(
			`SELECT url, "historyKey"
			 FROM "Exports"
			 WHERE "pubId" = $1 AND format = 'pdf' AND url IS NOT NULL AND TRIM(url) <> ''
			 ORDER BY "historyKey" DESC, "createdAt" DESC
			 LIMIT 1`,
			[pubId],
		);
		return res.rows[0] ?? null;
	}

	async getPubAuthors(pubId: string): Promise<AuthorRow[]> {
		const res = await this.pool.query(
			`SELECT COALESCE(pa.name, u."fullName") AS name,
			        COALESCE(pa.orcid, u.orcid) AS orcid
			 FROM "PubAttributions" pa
			 LEFT JOIN "Users" u ON u.id = pa."userId"
			 WHERE pa."pubId" = $1 AND pa."isAuthor" = true
			 ORDER BY pa."order" ASC NULLS LAST`,
			[pubId],
		);
		return res.rows;
	}

	async getCollectionAuthors(collectionId: string): Promise<AuthorRow[]> {
		const res = await this.pool.query(
			`SELECT COALESCE(ca.name, u."fullName") AS name,
			        COALESCE(ca.orcid, u.orcid) AS orcid
			 FROM "CollectionAttributions" ca
			 LEFT JOIN "Users" u ON u.id = ca."userId"
			 WHERE ca."collectionId" = $1
			 ORDER BY ca."order" ASC NULLS LAST`,
			[collectionId],
		);
		return res.rows;
	}

	async getPrimaryCollection(pubId: string): Promise<PrimaryCollectionRow | null> {
		const res = await this.pool.query(
			`SELECT col.id, col.title, col.kind,
			        COALESCE(NULLIF(TRIM(col.doi), ''), NULLIF(TRIM(col.metadata->>'doi'), '')) AS doi
			 FROM "CollectionPubs" cp
			 JOIN "Collections" col ON col.id = cp."collectionId"
			 WHERE cp."pubId" = $1
			 ORDER BY cp."isPrimary" DESC NULLS LAST, cp."createdAt" ASC
			 LIMIT 1`,
			[pubId],
		);
		return res.rows[0] ?? null;
	}

	/**
	 * Reads PubPub's License facet cascading Pub -> Primary Collection -> Community.
	 * Fails open to null if the read-only role lacks SELECT on FacetBindings/Licenses.
	 */
	async getLicenseKind(
		pubId: string | null,
		collectionId: string | null,
		communityId: string,
	): Promise<string | null> {
		try {
			const res = await this.pool.query(
				`SELECT l.kind,
				        CASE
				          WHEN $1::uuid IS NOT NULL AND fb."pubId" = $1::uuid THEN 1
				          WHEN $2::uuid IS NOT NULL AND fb."collectionId" = $2::uuid THEN 2
				          ELSE 3
				        END AS priority
				 FROM "FacetBindings" fb
				 JOIN "Licenses" l ON l."facetBindingId" = fb.id
				 WHERE l.kind IS NOT NULL
				   AND (
				     ($1::uuid IS NOT NULL AND fb."pubId" = $1::uuid)
				     OR ($2::uuid IS NOT NULL AND fb."collectionId" = $2::uuid)
				     OR fb."communityId" = $3
				   )
				 ORDER BY priority ASC
				 LIMIT 1`,
				[pubId, collectionId, communityId],
			);
			return res.rows[0]?.kind ?? null;
		} catch {
			return null;
		}
	}

	/**
	 * Direct verification by ID before issuing a permanent HTTP 410 tombstone.
	 * Returns true ONLY if the work genuinely no longer exists, lost its PID,
	 * or (for Pubs) no longer has any Releases / (for Collections) is no longer public.
	 */
	async isWorkConfirmedRemoved(kind: 'pub' | 'collection', id: string): Promise<boolean> {
		if (kind === 'pub') {
			const res = await this.pool.query(
				`SELECT p.doi, EXISTS (SELECT 1 FROM "Releases" r WHERE r."pubId" = p.id) AS "hasRelease"
				 FROM "Pubs" p WHERE p.id = $1`,
				[id],
			);
			const row = res.rows[0];
			if (!row) return true;
			return !row.doi || !String(row.doi).trim() || !row.hasRelease;
		}
		const res = await this.pool.query(
			`SELECT "isPublic",
			        COALESCE(NULLIF(TRIM(doi), ''), NULLIF(TRIM(metadata->>'doi'), '')) AS doi
			 FROM "Collections" WHERE id = $1`,
			[id],
		);
		const row = res.rows[0];
		if (!row) return true;
		return !row.isPublic || !row.doi;
	}

	async close(): Promise<void> {
		await this.pool.end();
	}
}
