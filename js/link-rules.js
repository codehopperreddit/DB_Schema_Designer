// Checks on foreign keys, with no DOM access: what a column may point at, and which
// foreign keys an edit would break.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./schema.js'));
    } else {
        root.LinkRules = factory(root.Schema);
    }
})(typeof self !== 'undefined' ? self : this, function (Schema) {
    // Everything that belongs to a type rather than to the column
    const SIZE_SETTINGS = ['length', 'precision', 'scale'];

    // The type without its size. char and varchar can be linked to each other.
    function typeFamily(column) {
        const { type } = Schema.resolveType(column);
        return type === 'char' ? 'varchar' : type;
    }

    const sameType = (a, b) => typeFamily(a) === typeFamily(b);

    // Whether a foreign key can point at this column alone
    const isKey = (table, columnName) =>
        Schema.uniqueKeys(table).some(key => key.length === 1 && key[0] === columnName);

    // Whether a column's reference is possible. With a constraint name it can be one part of a
    // longer key, because the columns that share the name are linked together.
    const canLinkTo = (table, { column, name }) => isKey(table, column) ||
        (Boolean(name) && Schema.uniqueKeys(table).some(key => key.includes(column)));

    // A copy of the column with another column's type and size. Settings that the new type can't
    // have are dropped.
    function withTypeOf(column, other) {
        const result = { ...column, type: other.type };
        SIZE_SETTINGS.forEach(setting => {
            delete result[setting];
            if (other[setting] !== undefined) result[setting] = other[setting];
        });
        if (!Schema.canAutoIncrement(result)) delete result.isAutoIncrement;
        if (result.default !== undefined && Schema.defaultSql(result, 'postgres').error) delete result.default;
        return result;
    }

    // Foreign keys that point at a table, or at one of its columns
    function linksTo(tables, tableId, columnName) {
        return Object.values(tables).flatMap(table => table.columns
            .map((column, index) => ({ tableId: table.id, index, column, label: `${table.name}.${column.name}` }))
            .filter(({ column }) => column.references && column.references.table === tableId &&
                (columnName === undefined || column.references.column === columnName)));
    }

    // What happens to foreign keys elsewhere when a table's columns change from
    // `table.columns` to `newColumns`. Both lists hold the same column at the same index.
    // Links that already had the problem are left out.
    function brokenLinks(tables, tableId, newColumns) {
        const table = tables[tableId];
        const newTable = { ...table, columns: newColumns };
        const noLongerKeys = [];
        const otherTypes = [];

        table.columns.forEach((before, index) => {
            const after = newColumns[index];
            const links = linksTo(tables, tableId, before.name);
            // Unique indexes still use the old name while a column is being renamed
            noLongerKeys.push(...links.filter(({ column }) => {
                const reference = { name: column.references.name, column: before.name };
                return canLinkTo(table, reference) && !canLinkTo(newTable, reference) &&
                    !canLinkTo(newTable, { ...reference, column: after.name });
            }));

            if (sameType(before, after)) return;
            // Follow the chain, because a linked column can itself be linked to
            const seen = new Set([before]);
            const follow = found => found.forEach(link => {
                if (seen.has(link.column) || !sameType(link.column, before)) return;
                seen.add(link.column);
                otherTypes.push(link);
                follow(linksTo(tables, link.tableId, link.column.name));
            });
            follow(links);
        });
        return { noLongerKeys, otherTypes };
    }

    // "orders.user_id, posts.author_id and 3 more"
    function listNames(names, max = 3) {
        const shown = names.length > max + 1 ? names.slice(0, max) : names;
        const rest = names.length - shown.length;
        const all = rest > 0 ? [...shown, `${rest} more`] : shown;
        return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0];
    }

    // name_copy, name_copy2, ... skipping names that are taken. Databases compare without case.
    function copyName(name, taken) {
        const used = new Set(taken.map(other => other.toLowerCase()));
        for (let number = 1; ; number++) {
            const copy = `${name}_copy${number > 1 ? number : ''}`;
            if (!used.has(copy.toLowerCase())) return copy;
        }
    }

    return { sameType, isKey, canLinkTo, withTypeOf, linksTo, brokenLinks, listNames, copyName };
});
