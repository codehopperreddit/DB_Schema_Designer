// Writes a prompt that people can give to any AI assistant. The answer can be pasted into
// the Import Schema dialog, so nothing is sent from this page.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.AiPrompt = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    // currentSql is the schema on the canvas, or empty to start from nothing
    function create(description, currentSql = '') {
        const task = currentSql
            ? `Change this PostgreSQL database schema: ${description}`
            : `Design a PostgreSQL database schema for this: ${description}`;
        return `${task}

Reply with SQL only, in one code block, following these rules:
- Use CREATE TABLE statements${currentSql ? ', and include every table, also the ones you did not change' : ''}.
- Give every table a primary key.
- Write foreign keys with REFERENCES, and add a join table for many-to-many links.
- Use lowercase names with underscores${currentSql ? ' for anything new, and keep existing names as they are' : ''}.
- Do not use enums, arrays, views, triggers, functions or INSERT statements.
${currentSql ? `\nThe current schema:\n\n\`\`\`sql\n${currentSql.trim()}\n\`\`\`\n` : ''}`;
    }

    return { create };
});
