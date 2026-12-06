const fs = require('node:fs');
const path = require('node:path');

const licenseNames = new Map([
    ['/publicdomain/zero/1.0', 'CC0 1.0'],
    ['/licenses/by/4.0', 'CC BY 4.0'],
    ['/licenses/by/3.0', 'CC BY 3.0']
]);

function readSources() {
    const json = fs.readFileSync(path.join(__dirname, 'audio-sources.json'), 'utf8');
    return JSON.parse(json.replace(/^\uFEFF/, ''));
}

function parseLicenseUrl(value) {
    let url;
    if (typeof value === 'string') {
        try {
            url = new URL(value);
        } catch {
            throw new Error('Invalid license URL');
        }
    }
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('Invalid license URL');
    }
    return url;
}

function licenseName(url) {
    const pathname = url.pathname.replace(/\/+$/, '');
    if (url.hostname === 'creativecommons.org' && !url.port) {
        const name = licenseNames.get(pathname);
        if (name) return name;
    }
    return url.origin + url.pathname;
}

function normalizeLicense(value) {
    return licenseName(parseLicenseUrl(value));
}

function isLicenseAllowed(source, license) {
    return license === 'CC0 1.0' || license === 'CC BY 4.0' ||
        (license === 'CC BY 3.0' && source.id === 464627 && source.exceptionApproved === true);
}

function readMetadata(sound) {
    if (!sound || !Number.isSafeInteger(sound.id) || typeof sound.name !== 'string' ||
        typeof sound.username !== 'string') {
        throw new Error('Invalid Freesound metadata');
    }
    const url = parseLicenseUrl(sound.license);
    return {
        id: sound.id,
        name: sound.name,
        username: sound.username,
        license: licenseName(url),
        licenseUrl: url.origin + url.pathname
    };
}

function validateMetadata(source, metadata) {
    const errors = [];
    if (metadata.id !== source.id) errors.push('Sound ID mismatch');
    if (metadata.name !== source.name) errors.push('Sound name mismatch');
    if (metadata.username.toLowerCase() !== source.username.toLowerCase()) errors.push('Author mismatch');
    if (metadata.license !== source.expectedLicense) errors.push('License mismatch');
    if (!isLicenseAllowed(source, metadata.license)) errors.push('License is not allowed');
    if (errors.length) throw new Error(errors.join('; '));
}

module.exports = { readSources, normalizeLicense, isLicenseAllowed, readMetadata, validateMetadata };
