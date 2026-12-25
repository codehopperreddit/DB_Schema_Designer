// Undo and redo as a list of saved states. A state is any string, here the schema as JSON.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.SchemaHistory = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    function create(limit = 100) {
        let states = [''];
        let position = 0;

        return {
            // Forget everything and start from this state
            reset(state) {
                states = [state];
                position = 0;
            },
            // Add a state after a change. Saving without a change adds nothing.
            record(state) {
                if (state === states[position]) return;
                states = states.slice(0, position + 1).concat(state).slice(-(limit + 1));
                position = states.length - 1;
            },
            // Loading a state can tidy it, so keep what is really on the canvas
            replaceCurrent(state) {
                states[position] = state;
            },
            canUndo: () => position > 0,
            canRedo: () => position < states.length - 1,
            undo: () => (position > 0 ? states[--position] : null),
            redo: () => (position < states.length - 1 ? states[++position] : null)
        };
    }

    return { create };
});
