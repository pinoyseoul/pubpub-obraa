import fs from 'node:fs';
import path from 'node:path';

export type SyncedEntry = {
	kind: 'pub' | 'collection';
	id: string;
	payloadHash: string;
	lastExportUrl?: string | null;
	lastExportHistoryKey?: number | null;
	lastSha256?: string | null;
	missingPolls: number;
	syncedAt: string;
};

export type StateData = {
	version: 1;
	entries: Record<string, SyncedEntry>;
};

export class StateStore {
	private filePath: string;
	private data: StateData;

	constructor(filePath: string) {
		this.filePath = filePath;
		this.data = this.load();
	}

	private load(): StateData {
		try {
			if (fs.existsSync(this.filePath)) {
				const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
				if (parsed && typeof parsed.entries === 'object') {
					return { version: 1, entries: parsed.entries };
				}
			}
		} catch (err: any) {
			console.warn(`[pubpub-obraa] Failed to read state file ${this.filePath}, starting fresh: ${err?.message}`);
		}
		return { version: 1, entries: {} };
	}

	get(pid: string): SyncedEntry | undefined {
		return this.data.entries[pid];
	}

	set(pid: string, entry: SyncedEntry): void {
		this.data.entries[pid] = entry;
	}

	delete(pid: string): void {
		delete this.data.entries[pid];
	}

	allEntries(): Array<[string, SyncedEntry]> {
		return Object.entries(this.data.entries);
	}

	count(): number {
		return Object.keys(this.data.entries).length;
	}

	save(): void {
		const dir = path.dirname(this.filePath);
		fs.mkdirSync(dir, { recursive: true });
		const tmp = `${this.filePath}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
		try {
			fs.renameSync(tmp, this.filePath);
		} catch (err: any) {
			if (err?.code === 'EXDEV' || err?.code === 'EBUSY' || err?.code === 'EPERM') {
				fs.copyFileSync(tmp, this.filePath);
				fs.unlinkSync(tmp);
			} else {
				throw err;
			}
		}
	}
}
