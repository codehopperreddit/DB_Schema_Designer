const js = require('@eslint/js');
const globals = require('globals');
const fs = require('node:fs');
const path = require('node:path');

// Scripts in js/ share values as globals, with `root.Name = factory()`. Collect the names,
// so a new file doesn't need a change here.
const shared = {};
for (const file of fs.readdirSync(path.join(__dirname, 'js'))) {
    const source = fs.readFileSync(path.join(__dirname, 'js', file), 'utf8');
    for (const [, name] of source.matchAll(/\broot\.(\w+) = /g)) shared[name] = 'readonly';
}

module.exports = [
    { ignores: ['vendor/'] },
    js.configs.recommended,
    { rules: { 'no-unused-vars': ['error', { ignoreRestSiblings: true, caughtErrors: 'none' }] } },
    {
        files: ['js/**/*.js'],
        languageOptions: {
            sourceType: 'script',
            // Papa and XLSX come from vendor/
            globals: { ...globals.browser, ...shared, module: 'readonly', require: 'readonly', Papa: 'readonly', XLSX: 'readonly' }
        }
    },
    {
        files: ['tests/**/*.js', '*.config.js'],
        languageOptions: {
            sourceType: 'commonjs',
            // Browser names are used inside page.evaluate
            globals: { ...globals.node, ...globals.browser }
        }
    }
];
