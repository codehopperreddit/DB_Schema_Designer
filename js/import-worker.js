// Runs ImportParser away from the page, so a large file doesn't freeze it.
// The page passes the address of its own copy of SheetJS as ?xlsx=.
importScripts('../vendor/papaparse-5.7.2.min.js', 'import-core.js', 'import-parser.js');

const parser = new ImportParser(() => {
    if (!self.XLSX) importScripts(new URL(self.location.href).searchParams.get('xlsx'));
});

self.onmessage = ({ data: { id, method, argument } }) => {
    try {
        self.postMessage({ id, result: parser[method](argument) });
    } catch (error) {
        self.postMessage({ id, error: error.message });
    }
};
self.postMessage({ ready: true });
