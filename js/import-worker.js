// Runs ImportParser away from the page, so a large file doesn't freeze it.
/* global importScripts */
importScripts('../vendor/papaparse-5.7.2.min.js', 'import-core.js', 'import-parser.js');

const parser = new ImportParser(() => {
    if (!self.XLSX) importScripts('../vendor/xlsx-0.20.3.full.min.js');
});

self.onmessage = ({ data: { id, method, argument } }) => {
    try {
        self.postMessage({ id, result: parser[method](argument) });
    } catch (error) {
        self.postMessage({ id, error: error.message });
    }
};
self.postMessage({ ready: true });
