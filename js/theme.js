// Light and dark mode. Loaded in <head> so the page never flashes the wrong colors.
(function () {
    const STORAGE_KEY = 'db-schema-designer.theme';
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

    // The visitor's own choice, or null to follow the system. Storage can be blocked.
    function savedTheme() {
        try {
            return localStorage.getItem(STORAGE_KEY);
        } catch (err) {
            return null;
        }
    }

    let chosen = savedTheme();

    function apply() {
        const dark = chosen ? chosen === 'dark' : systemDark.matches;
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        document.getElementById('theme-btn')?.setAttribute('aria-pressed', String(dark));
    }

    function toggle() {
        chosen = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        try {
            localStorage.setItem(STORAGE_KEY, chosen);
        } catch (err) {
            // The choice still applies until the page is closed
        }
        apply();
    }

    apply();
    systemDark.addEventListener('change', apply);
    document.addEventListener('DOMContentLoaded', () => {
        document.getElementById('theme-btn').addEventListener('click', toggle);
        apply();
    });
})();
