const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');

const host = '127.0.0.1';
const port = 4173;
const mimeTypes = new Map([
    ['.html', 'text/html; charset=utf-8'],
    ['.js', 'text/javascript; charset=utf-8'],
    ['.css', 'text/css; charset=utf-8'],
    ['.json', 'application/json; charset=utf-8'],
    ['.png', 'image/png'],
    ['.jpg', 'image/jpeg'],
    ['.jpeg', 'image/jpeg'],
    ['.webp', 'image/webp'],
    ['.gif', 'image/gif'],
    ['.svg', 'image/svg+xml'],
    ['.wav', 'audio/wav'],
    ['.mp3', 'audio/mpeg'],
    ['.ogg', 'audio/ogg'],
    ['.woff', 'font/woff'],
    ['.woff2', 'font/woff2'],
    ['.ico', 'image/x-icon']
]);

const privateNames = /^(?:node_modules|tests|scripts|reports|playwright-report|test-results|tmp|secrets?|credentials?|package(?:-lock)?\.json|playwright\.config\.js)(?:$|\.)/i;
const windowsDevices = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:$|\.)/i;

function isPublicSegment(segment) {
    return segment !== '' &&
        !segment.startsWith('.') &&
        !/[. ]$/.test(segment) &&
        !/[<>:"\\|?*~%\x00-\x1f\x7f]/.test(segment) &&
        !privateNames.test(segment) &&
        !windowsDevices.test(segment);
}

function getPublicSegments(urlPath) {
    if (urlPath === '/' || urlPath === '/index.html') {
        return ['index.html'];
    }

    const segments = urlPath.slice(1).split('/');
    if (!urlPath.startsWith('/') || segments.length < 2 ||
        !['assets', 'js'].includes(segments[0]) ||
        !segments.every(isPublicSegment)) {
        return null;
    }

    return segments;
}

async function findFile(root, segments) {
    let filename = root;

    // Check every component so a symlink or junction cannot redirect a subtree.
    for (const segment of segments) {
        filename = path.join(filename, segment);
        const metadata = await fs.lstat(filename);
        if (metadata.isSymbolicLink()) {
            return null;
        }
    }

    const realFilename = await fs.realpath(filename);
    return realFilename === filename ? filename : null;
}

async function serve(root, request, response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.setHeader('Allow', 'GET, HEAD');
        response.writeHead(405).end();
        return;
    }

    let urlPath;
    try {
        urlPath = decodeURIComponent(request.url.split('?', 1)[0]);
    } catch (error) {
        if (!(error instanceof URIError)) {
            throw error;
        }
        response.writeHead(400).end();
        return;
    }

    const segments = getPublicSegments(urlPath);
    const mimeType = mimeTypes.get(path.extname(urlPath === '/' ? '/index.html' : urlPath).toLowerCase());
    if (!segments || !mimeType) {
        response.writeHead(404).end();
        return;
    }

    const filename = await findFile(root, segments);
    if (!filename) {
        response.writeHead(404).end();
        return;
    }

    const metadata = await fs.stat(filename);
    if (!metadata.isFile()) {
        response.writeHead(404).end();
        return;
    }

    const body = request.method === 'GET' ? await fs.readFile(filename) : undefined;
    response.writeHead(200, {
        'Content-Type': mimeType,
        'Content-Length': body ? body.length : metadata.size
    }).end(body);
}

async function main() {
    const root = await fs.realpath(path.resolve(__dirname, '..'));
    const server = http.createServer((request, response) => {
        serve(root, request, response).catch(error => {
            if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) {
                response.writeHead(404).end();
                return;
            }
            console.error('HTTP request failed:', error.code ?? error.name);
            response.writeHead(500).end();
        });
    });

    server.on('error', error => {
        console.error('HTTP server failed:', error.message);
        process.exitCode = 1;
        if (process.connected) {
            process.disconnect();
        }
    });

    function shutdown() {
        server.close(() => {
            if (process.connected) {
                process.disconnect();
            }
        });
        server.closeAllConnections();
    }

    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    if (process.connected) {
        process.once('disconnect', shutdown);
    }

    server.listen(port, host, () => {
        console.log('Test server listening on http://' + host + ':' + port);
    });
}

main().catch(error => {
    console.error('HTTP server failed:', error.message);
    process.exitCode = 1;
    if (process.connected) {
        process.disconnect();
    }
});
