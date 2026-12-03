import {defineConfig, devices} from '@playwright/test';

// Ports: 4173 = player origin (with _headers), 5173 = allowed dev parent,
// 5174 = parent that is NOT allowed, 5175 = player copy served WITHOUT _headers (so the
// bridge's own origin check can be tested separately from CSP frame-ancestors).
export default defineConfig({
    testDir: 'e2e',
    timeout: 120_000,
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['list'], ['html', {open: 'never'}]] : 'list',
    use: {
        ...devices['Desktop Chrome'],
        trace: 'retain-on-failure',
        launchOptions: {
            // WebGL for scratch-render in headless CI: software GL via SwiftShader.
            args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        }
    },
    projects: [{name: 'chromium'}],
    webServer: {
        command: 'node scripts/serve.mjs --frame 4173 --host 5173 --host 5174 --host 5175',
        url: 'http://127.0.0.1:4173/player.html',
        reuseExistingServer: !process.env.CI,
        stdout: 'ignore'
    }
});
