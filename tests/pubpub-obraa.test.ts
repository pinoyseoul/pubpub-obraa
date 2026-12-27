import assert from 'node:assert/strict';
import test from 'node:test';

import { maskToken } from '../src/config.js';
import {
	isPrivateOrLocalHost,
	mapCollectionResourceType,
	mapLicenseKind,
	mapResourceType,
	normalizeOrcid,
	normalizePid,
} from '../src/sync.js';

test('normalizePid handles DOIs, ARKs, Handles, and rejects perma links', () => {
	assert.equal(normalizePid('https://doi.org/10.1234/abcd'), '10.1234/abcd');
	assert.equal(normalizePid('doi:10.1234/abcd'), '10.1234/abcd');
	assert.equal(normalizePid('https://n2t.net/ark:/99999/j1test'), 'ark:99999/j1test');
	assert.equal(normalizePid('ark:99999/J1Test'), 'ark:99999/j1test');
	assert.equal(normalizePid('hdl:1234/5678'), 'hdl:1234/5678');
	assert.equal(normalizePid('perma:ABCD-1234'), null);
});

test('isPrivateOrLocalHost blocks localhost and RFC1918 hosts', () => {
	assert.equal(isPrivateOrLocalHost('localhost'), true);
	assert.equal(isPrivateOrLocalHost('pubpub.internal'), true);
	assert.equal(isPrivateOrLocalHost('10.0.0.5'), true);
	assert.equal(isPrivateOrLocalHost('192.168.1.10'), true);
	assert.equal(isPrivateOrLocalHost('172.16.0.2'), true);
	assert.equal(isPrivateOrLocalHost('press.example.edu'), false);
});

test('resource type, license mapping, ORCID normalization, and token masking', () => {
	assert.equal(mapResourceType('book'), 'BookChapter');
	assert.equal(mapResourceType('conference'), 'ConferencePaper');
	assert.equal(mapResourceType('issue'), 'JournalArticle');
	assert.equal(mapResourceType(null), 'JournalArticle');
	assert.equal(mapCollectionResourceType('issue'), 'Journal');
	assert.equal(mapCollectionResourceType('book'), 'Book');
	assert.equal(mapCollectionResourceType('conference'), 'ConferenceProceeding');
	assert.equal(mapCollectionResourceType(null), 'Collection');
	assert.deepEqual(mapLicenseKind('copyright'), {
		license: 'All Rights Reserved',
		rightsStatus: 'all_rights_reserved',
	});
	assert.deepEqual(mapLicenseKind('cc-0'), {
		license: 'CC0-1.0',
		rightsStatus: 'public_domain',
	});
	assert.deepEqual(mapLicenseKind('cc-by-nc'), {
		license: 'CC-BY-NC-4.0',
		rightsStatus: 'open_license',
	});
	assert.equal(normalizeOrcid('https://orcid.org/0000-0002-1825-0097'), '0000-0002-1825-0097');
	assert.equal(maskToken('ob_partner_1234567890abcd'), 'ob_partner_***abcd');
});
