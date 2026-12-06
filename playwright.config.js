const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
    testDir: './tests/e2e',

    fullyParallel: false,
    workers: 1,
    retries: 0,

    timeout: 30_000,

    expect: {
        timeout: 5_000
    },

    reporter: [
        ['list'],
        ['html', {
            outputFolder: 'playwright-report',
            open: 'never'
        }]
    ],

    outputDir: 'test-results',

    webServer: {
        command: 'node scripts/serve-test.js',
        url: 'http://127.0.0.1:4173/index.html',
        timeout: 30_000,
        reuseExistingServer: false,
        stdout: 'pipe',
        stderr: 'pipe'
    },

    use: {
        baseURL: 'http://127.0.0.1:4173',

        headless: true,

        screenshot: 'only-on-failure',
        trace: 'retain-on-failure',
        video: 'retain-on-failure'
    },

    projects: [
        {
            name: 'chromium',
            use: {
                ...devices['Desktop Chrome']
            }
        }
    ]
});
