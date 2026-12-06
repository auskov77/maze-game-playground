const { after, test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { readSources, readMetadata, validateMetadata } = require('./license-utils');

const apiKey = process.env.FREESOUND_API_KEY?.trim();
const configurationError = apiKey ? null : 'FREESOUND_API_KEY is not configured';
const reportFile = path.resolve(__dirname, '../../test-results/licenses/audio-licenses-report.json');
const results = [];

async function getSound(id) {
    let response;
    try {
        response = await fetch('https://freesound.org/apiv2/sounds/' + id + '/', {
            headers: { Authorization: 'Token ' + apiKey },
            redirect: 'error',
            signal: AbortSignal.timeout(15000)
        });
    } catch {
        throw new Error('Freesound request failed or timed out');
    }

    if (response.status !== 200) {
        throw new Error('Freesound HTTP ' + response.status);
    }

    try {
        return await response.json();
    } catch {
        throw new Error('Freesound response is not valid JSON');
    }
}

function redact(value) {
    if (typeof value !== 'string' || !apiKey) return value;
    return value.replaceAll(apiKey, '[REDACTED]').replaceAll(encodeURIComponent(apiKey), '[REDACTED]');
}

if (configurationError) {
    test('LIC-API: configuration', () => {
        throw new Error(configurationError);
    });
} else {
    for (const source of readSources()) {
        test('LIC-API: Freesound ID ' + source.id, async () => {
            const result = {
                task: source.task,
                bug: source.bug,
                id: source.id,
                expectedName: source.name,
                expectedAuthor: source.username,
                expectedLicense: source.expectedLicense,
                actualId: null,
                actualName: null,
                actualAuthor: null,
                actualLicense: null,
                licenseUrl: null,
                status: 'FAILED',
                error: null
            };
            try {
                const metadata = readMetadata(await getSound(source.id));
                Object.assign(result, {
                    actualId: metadata.id,
                    actualName: redact(metadata.name),
                    actualAuthor: redact(metadata.username),
                    actualLicense: redact(metadata.license),
                    licenseUrl: redact(metadata.licenseUrl)
                });
                validateMetadata(source, metadata);
                result.status = 'PASSED';
            } catch (error) {
                result.error = redact(error.message);
                throw new Error(result.error);
            } finally {
                results.push(result);
            }
        });
    }
}

after(() => {
    const passed = results.filter(result => result.status === 'PASSED').length;
    const failed = results.length - passed;
    const report = {
        generatedAt: new Date().toISOString(),
        status: configurationError ? 'CONFIGURATION_ERROR' : failed ? 'FAILED' : 'PASSED',
        configurationError,
        total: results.length,
        passed,
        failed,
        results
    };
    fs.mkdirSync(path.dirname(reportFile), { recursive: true });
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 4) + '\n', 'utf8');
});
