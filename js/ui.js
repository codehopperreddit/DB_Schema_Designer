// Shared interface pieces: dialogs, messages, icons and the small-screen menus.
(function (root) {
    // Dialogs marked data-confirm-discard hold typed work. The first Escape warns, the second closes.
    const DISCARD_WARNING = 'Press Escape again to discard your changes.';

    const changed = new WeakSet();
    const returnTableIds = new WeakMap();

    function openDialog(dialog) {
        if (dialog.open) return;
        changed.delete(dialog);
        clearErrors(dialog);
        // Saving redraws the table, which removes the button that opened the dialog.
        // Remember its table so the focus has somewhere to return to.
        const opener = document.activeElement;
        returnTableIds.set(dialog, opener?.closest('.table-card')?.id || opener?.dataset.id);
        dialog.showModal();
    }

    function closeDialog(dialog) {
        dialog.close();
    }

    function isDialogOpen() {
        return document.querySelector('dialog[open]') !== null;
    }

    function initDialog(dialog) {
        const markChanged = () => changed.add(dialog);
        dialog.addEventListener('input', markChanged);
        dialog.addEventListener('change', markChanged);

        dialog.addEventListener('cancel', event => {
            // A file input also sends "cancel" when its file picker is closed
            if (event.target !== dialog) return;
            if (dialog.hasAttribute('data-confirm-discard') && changed.has(dialog)) {
                event.preventDefault();
                changed.delete(dialog);
                toast(DISCARD_WARNING);
            }
        });

        dialog.addEventListener('close', () => {
            // The browser has already returned the focus if the opener is still there
            const focused = document.activeElement;
            if (focused && focused !== document.body && !dialog.contains(focused)) return;
            document.getElementById(returnTableIds.get(dialog))?.focus({ preventScroll: true });
        });
    }

    // Show a message under a field and move the focus there
    function fieldError(field, message) {
        clearFieldError(field);
        const error = document.createElement('p');
        error.className = 'field-error';
        error.id = `${field.id}-error`;
        error.textContent = message;
        // The file input sits on top of its button, so its message goes below both
        (field.closest('.file-input-wrapper') || field).after(error);
        field.setAttribute('aria-invalid', 'true');
        // After any hint the field already has
        field.setAttribute('aria-describedby', [field.getAttribute('aria-describedby'), error.id].filter(Boolean).join(' '));
        field.focus();

        const clear = () => clearFieldError(field);
        field.addEventListener('input', clear, { once: true });
        field.addEventListener('change', clear, { once: true });
    }

    function clearFieldError(field) {
        document.getElementById(`${field.id}-error`)?.remove();
        field.removeAttribute('aria-invalid');
        const hint = (field.getAttribute('aria-describedby') || '').replace(`${field.id}-error`, '').trim();
        if (hint) field.setAttribute('aria-describedby', hint);
        else field.removeAttribute('aria-describedby');
    }

    function clearErrors(container) {
        container.querySelectorAll('[aria-invalid]').forEach(clearFieldError);
    }

    // Show a short message that disappears by itself
    let toastTimer;
    function toast(message) {
        let element = document.getElementById('toast');
        if (!element) {
            element = document.createElement('div');
            element.id = 'toast';
            element.className = 'toast';
            element.setAttribute('role', 'status');
        }
        // The page behind an open dialog is covered and hidden from screen readers
        (document.querySelector('dialog[open]') || document.body).appendChild(element);
        element.textContent = '';
        clearTimeout(toastTimer);
        // Screen readers only announce text that changes after the element is on the page
        requestAnimationFrame(() => { element.textContent = message; });
        toastTimer = setTimeout(() => element.remove(), 4000);
    }

    // An icon from the sprite in index.html. Without a label it is hidden from screen readers.
    function icon(name, label) {
        const access = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"';
        const title = label ? `<title>${label}</title>` : '';
        return `<svg class="icon" ${access}>${title}<use href="#icon-${name}"></use></svg>`;
    }

    // Black or white, whichever is easier to read on a #rgb or #rrggbb color
    function textColorOn(color) {
        const digits = color.slice(1);
        const hex = digits.length < 6 ? [...digits].map(digit => digit + digit).join('') : digits;
        const [red, green, blue] = [0, 2, 4].map(start => {
            const value = parseInt(hex.slice(start, start + 2), 16) / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        // Above this, black has more contrast than white
        return luminance > 0.179 ? '#000000' : '#ffffff';
    }

    // On small screens the sidebar and the toolbar buttons open from their own button
    function initPanel(button, panel) {
        const setOpen = open => {
            panel.classList.toggle('open', open);
            button.setAttribute('aria-expanded', String(open));
        };
        button.addEventListener('click', () => setOpen(!panel.classList.contains('open')));
        document.addEventListener('click', event => {
            // A click can redraw the panel, so look at where the click was when it started
            const path = event.composedPath();
            const usedPanel = path.includes(panel) && !event.target.closest('[data-closes-panel]');
            if (!usedPanel && !path.includes(button)) setOpen(false);
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && panel.classList.contains('open') && !isDialogOpen()) {
                setOpen(false);
                button.focus();
            }
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        document.querySelectorAll('dialog').forEach(initDialog);
        initPanel(document.getElementById('sidebar-btn'), document.getElementById('sidebar'));
        initPanel(document.getElementById('menu-btn'), document.getElementById('toolbar-actions'));
    });

    root.UI = { openDialog, closeDialog, isDialogOpen, fieldError, toast, icon, textColorOn };
})(self);
