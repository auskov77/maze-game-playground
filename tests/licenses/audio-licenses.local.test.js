const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readSources, normalizeLicense, isLicenseAllowed, readMetadata, validateMetadata } = require('./license-utils');

const fields = ['id', 'name', 'username', 'expectedLicense', 'task', 'bug'];
const source = { id: 123, name: 'Example.wav', username: 'ExampleAuthor', expectedLicense: 'CC0 1.0' };
const sound = { id: 123, name: 'Example.wav', username: 'exampleauthor',
    license: 'https://creativecommons.org/publicdomain/zero/1.0/' };

test('LIC-R-01: source JSON parses', () => {
    assert.ok(Array.isArray(readSources()));
});
test('LIC-R-02: exactly ten sources', () => {
    assert.equal(readSources().length, 10);
});
test('LIC-R-03: IDs are unique', () => {
    const ids = readSources().map(entry => entry.id);
    assert.equal(new Set(ids).size, ids.length);
});
test('LIC-R-04: source fields have valid types', () => {
    for (const entry of readSources()) {
        assert.ok(Number.isSafeInteger(entry.id) && entry.id > 0);
        for (const field of fields.slice(1)) {
            assert.equal(typeof entry[field], 'string', field);
            assert.ok(entry[field].trim(), field);
        }
        if (Object.hasOwn(entry, 'exceptionApproved')) {
            assert.equal(typeof entry.exceptionApproved, 'boolean');
        }
    }
});
test('LIC-R-05: all required fields are present', () => {
    for (const entry of readSources()) {
        for (const field of fields) assert.ok(Object.hasOwn(entry, field), field);
    }
});
test('LIC-R-06: CC0 1.0 is accepted', () => {
    assert.ok(isLicenseAllowed(source, 'CC0 1.0'));
    assert.doesNotThrow(() => validateMetadata(source, readMetadata(sound)));
});
test('LIC-R-07: CC BY 4.0 is accepted', () => {
    assert.ok(isLicenseAllowed(source, 'CC BY 4.0'));
});
test('LIC-R-08: only the documented source has the approved exception', () => {
    const sources = readSources();
    const exceptions = sources.filter(entry => entry.exceptionApproved === true);
    assert.deepEqual(exceptions.map(entry => entry.id), [464627]);
    assert.equal(exceptions[0].expectedLicense, 'CC BY 3.0');
    for (const entry of sources) {
        assert.ok(isLicenseAllowed(entry, entry.expectedLicense), String(entry.id));
    }
});
test('LIC-R-09: other CC BY 3.0 exceptions are rejected', () => {
    for (const entry of [
        { id: 123, exceptionApproved: true },
        { id: 464627 },
        { id: 464627, exceptionApproved: false },
        { id: 464627, exceptionApproved: 'true' }
    ]) assert.equal(isLicenseAllowed(entry, 'CC BY 3.0'), false);
});
test('LIC-R-10: forbidden licenses are rejected even for ID 464627', () => {
    const approved = { id: 464627, exceptionApproved: true };
    for (const license of ['CC BY-NC 4.0', 'CC BY-SA 4.0', 'CC BY 2.0', 'Unknown']) {
        assert.equal(isLicenseAllowed(approved, license), false);
    }
    const metadata = readMetadata({ ...sound, license: 'https://creativecommons.org/licenses/by-nc/4.0/' });
    assert.throws(() => validateMetadata({ ...source, expectedLicense: metadata.license }, metadata),
        /License is not allowed/);
});
test('LIC-R-11: Creative Commons URLs are normalized', () => {
    assert.equal(normalizeLicense('http://creativecommons.org/publicdomain/zero/1.0/'), 'CC0 1.0');
    assert.equal(normalizeLicense('https://creativecommons.org/licenses/by/4.0'), 'CC BY 4.0');
    assert.equal(normalizeLicense('https://creativecommons.org/licenses/by/3.0/'), 'CC BY 3.0');
    assert.equal(normalizeLicense('https://example.com/licenses/by/4.0/'), 'https://example.com/licenses/by/4.0/');
});
test('LIC-R-12: malformed or non-HTTP license URLs are rejected', () => {
    for (const url of ['not-a-url', '/licenses/by/4.0', 'file:///licenses/by/4.0', null]) {
        assert.throws(() => normalizeLicense(url), /Invalid license URL/);
    }
});
test('LIC-R-13: a wrong ID is detected', () => {
    assert.throws(() => validateMetadata(source, readMetadata({ ...sound, id: 456 })), /Sound ID mismatch/);
});
test('LIC-R-14: case or whitespace changes in the name are detected', () => {
    for (const name of ['example.wav', 'Example.wav ']) {
        assert.throws(() => validateMetadata(source, readMetadata({ ...sound, name })), /Sound name mismatch/);
    }
});
test('LIC-R-15: a wrong author is detected', () => {
    assert.throws(() => validateMetadata(source, readMetadata({ ...sound, username: 'Other' })), /Author mismatch/);
});
test('LIC-R-16: a wrong license is detected even if it is permitted', () => {
    const metadata = readMetadata({ ...sound, license: 'https://creativecommons.org/licenses/by/4.0/' });
    assert.throws(() => validateMetadata(source, metadata), /License mismatch/);
});
