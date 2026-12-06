const { readFileSync, realpathSync, statSync } = require('node:fs');
const path = require('node:path');

const root = realpathSync(path.join(__dirname, '..'));
const documents = [
    'README.md', 'AGENTS.md', 'docs/REQUIREMENTS.md', 'docs/TEST-PLAN.md',
    'docs/TEST-CASES.md', 'docs/TEST-RESULTS.md', 'docs/BUGS.md',
    'docs/ROADMAP.md', 'docs/PROJECT-STATE.md'
];
const { scripts } = require('../package.json');
const obsolete = [
    /браузерное тестирование\s+(?:не\s+проводилось|отсутствует)/iu,
    /(?:браузерные|playwright[- ])\s*тесты\s+(?:отсутствуют|не\s+реализованы)/iu,
    /(?:удары без выстрела|рукопашные атаки)\s+(?:пока\s+)?не\s+наносят\s+урон/iu
];
const generated = /^(?:test-results|playwright-report)\//;
const localMention = /^(?:(?:\.\.?\/)?(?:assets|docs|js|reports|scripts|tests|test-results|playwright-report)\/[\w./-]*|(?:\.\.?\/)?(?:index\.html|package(?:-lock)?\.json|playwright\.config\.js|AGENTS\.md))$/;
const errors = [];

function report(file, line, message) {
    errors.push(file + ':' + line + ': ' + message);
}

function insideRoot(filename) {
    const relative = path.relative(root, filename);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function checkPath(file, line, target, base) {
    let filename;
    try {
        filename = path.resolve(base, decodeURIComponent(target.split(/[?#]/, 1)[0]));
    } catch {
        report(file, line, 'Некорректное кодирование пути "' + target + '"');
        return;
    }
    if (!insideRoot(filename)) {
        report(file, line, 'Путь выходит за пределы проекта "' + target + '"');
        return;
    }
    try {
        if (!insideRoot(realpathSync(filename))) {
            report(file, line, 'Путь ведёт за пределы проекта "' + target + '"');
        }
    } catch {
        report(file, line, 'Локальный путь недоступен "' + target + '"');
    }
}

function checkDocument(file) {
    const filename = path.join(root, file);
    let content;
    try {
        content = readFileSync(filename, 'utf8');
    } catch {
        report(file, 1, 'Обязательный документ недоступен');
        return;
    }
    let fenced = false;
    for (const [index, text] of content.split(/\r?\n/).entries()) {
        const line = index + 1;
        if (/^\s*(?:```|~~~)/.test(text)) {
            fenced = !fenced;
            continue;
        }
        if (!fenced) {
            for (const [, angled, bare] of text.matchAll(/\]\(\s*(?:<([^>]+)>|([^\s)]+))/g)) {
                const target = angled ?? bare;
                if (/^(?:https?:|mailto:|\/\/|#)/i.test(target)) continue;
                checkPath(file, line, target, path.dirname(filename));
            }
            for (const [, code] of text.matchAll(/\x60([^\x60]+)\x60/g)) {
                // Generated reports are only present after their corresponding run.
                for (const token of code.split(/\s+/).filter(token => localMention.test(token) && !generated.test(token))) {
                    const base = token.startsWith('.') ? path.dirname(filename) : root;
                    checkPath(file, line, token, base);
                }
            }
            if (file === 'README.md' && obsolete.some(pattern => pattern.test(text))) {
                report(file, line, 'Устаревшее утверждение об игре или тестах');
            }
        }
        if (file === 'README.md') {
            for (const [, command] of text.matchAll(/\bnpm(?:\.cmd)?\s+run(?:-script)?\s+([\w:-]+)/g)) {
                if (!Object.hasOwn(scripts, command)) {
                    report(file, line, 'Неизвестная команда npm "' + command + '"');
                }
            }
        }
    }
}

for (const file of documents) checkDocument(file);
if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
} else {
    console.log('Документы проверены: ' + documents.length);
}
