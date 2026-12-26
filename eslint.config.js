const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
    { ignores: ['vendor/'] },
    js.configs.recommended,
    {
        files: ['js/**/*.js'],
        languageOptions: {
            sourceType: 'script',
            // Papa, XLSX and Schema come from the other script tags in index.html
            globals: { ...globals.browser, module: 'readonly', Papa: 'readonly', XLSX: 'readonly', Schema: 'readonly' }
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
