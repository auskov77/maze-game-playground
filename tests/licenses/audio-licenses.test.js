
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Загрузка тестовых данных
const sources = JSON.parse(
    fs.readFileSync(
        path.join(__dirname, 'audio-sources.json'),
        'utf8'
    ).replace(/^\uFEFF/, '')
);

const API_KEY = process.env.FREESOUND_API_KEY;
const BASE_URL = 'https://freesound.org/apiv2/sounds';

const allowedLicenses = new Set([
    'CC0 1.0',
    'CC BY 4.0'
]);

const report = [];

// Приведение URL лицензии к единому формату
function normalizeLicense(value) {
    const url = new URL(value);

    if (url.hostname !== 'creativecommons.org') {
        return value;
    }

    const licensePath = url.pathname.replace(/\/+$/, '');

    const licenses = {
        '/publicdomain/zero/1.0': 'CC0 1.0',
        '/licenses/by/4.0': 'CC BY 4.0',
        '/licenses/by/3.0': 'CC BY 3.0'
    };

    return licenses[licensePath] || value;
}

// Проверка допустимости лицензии
function isLicenseAllowed(source, license) {
    if (allowedLicenses.has(license)) {
        return true;
    }

    return (
        source.id === 464627 &&
        source.exceptionApproved === true &&
        license === 'CC BY 3.0'
    );
}

// Получение метаданных Freesound
async function getSound(id) {
    const response = await fetch(
        `${BASE_URL}/${id}/`,
        {
            headers: {
                Authorization: `Token ${API_KEY}`
            },
            signal: AbortSignal.timeout(15000)
        }
    );

    assert.equal(
        response.status,
        200,
        `Freesound ID ${id}: HTTP ${response.status}`
    );

    return response.json();
}

// Проверка конфигурации
test('LIC-API: configuration', () => {
    assert.ok(
        API_KEY,
        'FREESOUND_API_KEY is not configured'
    );

    assert.equal(sources.length, 10);

    const ids = sources.map(source => source.id);

    assert.equal(
        new Set(ids).size,
        ids.length,
        'Duplicate Freesound IDs'
    );

    const exceptions = sources.filter(
        source => source.exceptionApproved === true
    );

    assert.equal(exceptions.length, 1);
    assert.equal(exceptions[0].id, 464627);
    assert.equal(
        exceptions[0].expectedLicense,
        'CC BY 3.0'
    );
});

// Проверка каждой аудиозаписи
for (const source of sources) {
    test(
        `${source.task}: ${source.id} - ${source.name}`,
        async () => {
            const result = {
                task: source.task,
                bug: source.bug,
                id: source.id,
                expectedName: source.name,
                expectedAuthor: source.username,
                expectedLicense: source.expectedLicense,
                actualName: null,
                actualAuthor: null,
                actualLicense: null,
                licenseUrl: null,
                status: 'FAILED',
                error: null
            };

            try {
                assert.ok(
                    API_KEY,
                    'FREESOUND_API_KEY is not configured'
                );

                const sound = await getSound(source.id);

                const actualLicense =
                    normalizeLicense(sound.license);

                result.actualName = sound.name;
                result.actualAuthor = sound.username;
                result.actualLicense = actualLicense;
                result.licenseUrl = sound.license;

                // Проверка ID
                assert.equal(
                    sound.id,
                    source.id,
                    'Sound ID mismatch'
                );

                // Проверка автора
                assert.equal(
                    sound.username.toLowerCase(),
                    source.username.toLowerCase(),
                    'Author mismatch'
                );

                // Проверка лицензии
                assert.equal(
                    actualLicense,
                    source.expectedLicense,
                    'License mismatch'
                );

                // Проверка требований проекта
                assert.ok(
                    isLicenseAllowed(source, actualLicense),
                    'License is not allowed'
                );

                result.status = 'PASSED';

                console.log(
                    `PASS | ${source.id} | ` +
                    `${sound.name} | ${actualLicense}`
                );

            } catch (error) {
                result.error = error.message;

                console.error(
                    `FAIL | ${source.id} | ${error.message}`
                );

                throw error;

            } finally {
                report.push(result);
            }
        }
    );
}

// Формирование итогового JSON-отчёта
after(() => {
    const reportDir = path.join(
        __dirname,
        '..',
        '..',
        'reports'
    );

    fs.mkdirSync(reportDir, { recursive: true });

    const passed = report.filter(
        item => item.status === 'PASSED'
    ).length;

    const failed = report.filter(
        item => item.status === 'FAILED'
    ).length;

    const summary = {
        generatedAt: new Date().toISOString(),
        total: report.length,
        passed,
        failed,
        results: report
    };

    const reportFile = path.join(
        reportDir,
        'audio-licenses-report.json'
    );

    fs.writeFileSync(
        reportFile,
        JSON.stringify(summary, null, 4),
        'utf8'
    );

    console.log('\n=== AUDIO LICENSE REPORT ===');
    console.log(`Total:  ${report.length}`);
    console.log(`Passed: ${passed}`);
    console.log(`Failed: ${failed}`);
    console.log(`Report: ${reportFile}`);
});
