# DB Schema Designer

Web-based Database Schema Design and Modeling Tool 

Available here: https://codehopperreddit.github.io/DB_Schema_Designer

# Features

- Create and manage tables: Add, edit, and delete database tables
- Define columns: Specify column names, data types, and constraints (primary key, foreign key, unique, not null), plus auto-increment, default values and comments
- Add indexes: Index one or more columns from the table's edit dialog
- Create relationships: Establish foreign key relationships between tables with visual connections
- Edit in place: Click a column's name or type to change it, double-click a table's name to rename it, and drag a column by its handle to reorder it
- Right-click menu: Rename, duplicate or delete a table, column or relationship
- Foreign key checks: Get a warning when a link points at a column that isn't a key, or when the types differ
- Drag and position: Arrange your schema visually by dragging tables, or let "Arrange" do it
- Relationship lines: Each line joins its own columns and shows one or many, required or optional
- Color coding: Assign different colors to tables for better organization
- Autosave: Your work is kept in this browser, so a refresh doesn't lose it
- Projects: Keep several named schemas and switch between them
- Backups: Older versions are kept while you edit and before an import or clear, and can be restored
- Share links: Send a schema as a link. It is packed into the link itself, so nothing is uploaded
- Undo and redo: Step back and forward through your changes, with Ctrl+Z and Ctrl+Shift+Z
- Templates: Start from an online shop, a blog or a booking system
- Export: Save your work as JSON or [DBML](https://dbml.dbdiagram.io/docs), or export SQL for PostgreSQL, MySQL or SQLite
- Import: Paste JSON, DBML or SQL. SQL can come from PostgreSQL, MySQL, SQLite or SQL Server, including database dumps
- AI help: Copy a prompt for any AI assistant and paste its answer back. The page itself sends nothing
- Schema check: The export dialog lists what the chosen database would reject
- Pan and zoom: Move around large schemas, fit everything on screen, or jump to a table from the sidebar
- Dark mode: Follows your system, or switch it at the top right
- Small screens: The sidebar and toolbar fold away on phones
- Keyboard: Everything can be reached with Tab. Select a table, then move it with the arrow keys, or faster with Shift

# Privacy

Everything runs in your browser. The schemas you draw and the spreadsheets you import are not uploaded anywhere.

# How to Use

- Create tables with the "New table" button
- Add columns using the "Add column" button on each table
- Create relationships by dragging the dot at the end of a column onto another column, or by marking a column as a foreign key
- Arrange your schema by dragging tables around the canvas
- Export your work using the Export button 
- Rename the project at the top of the sidebar, and use Projects to start or open another

Projects and backups stay in one browser on one device. Export a project as JSON to keep a copy elsewhere.

## Canvas controls

| Action | How |
|---|---|
| Move around | Drag empty canvas, or drag anywhere with the middle mouse button |
| Zoom | Ctrl or Cmd with the wheel, pinch, or the buttons. Click the percentage for 100% |
| Select several tables | Shift-click them, or hold Shift and drag a box |
| Move without snapping | Hold Alt while dragging |
| Cancel a drag | Escape |
| Show only key columns | The arrow in the table's header |

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| N | New table |
| C | Add a column to the selected table |
| F2 | Rename the selected table or focused column |
| Ctrl+Z, Ctrl+Shift+Z | Undo and redo. On a Mac, use Cmd |
| Ctrl+D or Cmd+D | Duplicate the selected tables or focused column |
| Alt+Up, Alt+Down | Move the focused column |
| Delete or Backspace | Delete the selected tables or line, or the focused column |
| Enter | Save the open table or column dialog |

# Standout Features: 

## "Import spreadsheet" Button 
 
### Intelligent File Processing:
- Reads CSV, TSV and Excel files (.xlsx, .xlsm, .xls, .ods), one or several at a time
- Choose, drop or paste: cells copied from a spreadsheet work too
- Every sheet of a workbook can become a table
- Finds the header row below titles, and lets you change it or the text encoding
- Shows a preview of your data, and points out damaged rows
- Large files are read in the background and can be stopped


## Smart Data Type Inference:

- Checks every value in a column, not only the first rows
- Detects whole numbers, decimals, dates, times, yes/no values, JSON, UUIDs and text
- Keeps codes such as zip codes and phone numbers as text
- Identifies primary keys


## Suggested Relationships:

- Links columns such as `orders.customer_id` to `customers.id`, between imported files and with tables already on the canvas
- Compares the values, and only ticks a link when all of them match


## Rows in the SQL Export:

- SQL export can include the imported rows as INSERT statements, for files with up to 50,000 rows
- Rows are kept until you close or refresh the page


## Customizable Column Settings:

- Edit column names to make them database-friendly
- Adjust inferred data types if needed
- Set primary keys and NOT NULL constraints
- Include/exclude specific columns from the final table


## Table Customization:

- Set a custom table name (defaults to the filename)
- Choose a color for your new table

# JSON Format

This is the format that "Export" writes and "Import schema" reads:

```json
{
  "tables": {
    "table_1": {
      "name": "users",
      "x": 50,
      "y": 50,
      "color": "#3498db",
      "columns": [
        { "name": "id", "type": "int", "isPrimaryKey": true, "isNotNull": true }
      ]
    },
    "table_2": {
      "name": "orders",
      "x": 400,
      "y": 50,
      "columns": [
        {
          "name": "user_id",
          "type": "int",
          "isForeignKey": true,
          "references": { "table": "table_1", "column": "id" }
        }
      ]
    }
  }
}
```

A column can also have `isUnique`, `isAutoIncrement`, `default`, `comment`, `length` (varchar and char), and `precision` and `scale` (decimal). `references` can also have `onDelete` and `onUpdate` (`CASCADE`, `SET NULL` or `RESTRICT`) and a constraint `name`. Columns that share a constraint name form one foreign key. A table can have `indexes`, such as `[{ "columns": ["last", "first"], "isUnique": true }]`.

Only `tables`, each table's `name`, and each column's `name` and `type` are required. Exported files also list the foreign keys under `relationships`, which is optional when importing.

# Development

The app is a static site: open `index.html` or serve the folder. There is no build step.

- `index.html`: the page, its styles and its dialogs
- `js/schema.js`: checking schema files and generating SQL, with no page access
- `js/schema-check.js`: finding what a database would reject
- `js/column-settings.js` and `js/export.js`: the SQL settings in the dialogs, and the export dialog
- `js/app.js`: tables, columns and dialogs
- `js/canvas.js` and `js/layout.js`: lines, dragging, selection, zoom and automatic layout
- `js/history.js`: undo and redo steps
- `js/schema-import.js`, `js/sql-parser.js` and `js/dbml.js`: reading SQL and DBML
- `js/templates.js` and `js/ai-prompt.js`: the templates, and the prompt for AI assistants
- `js/project*.js`: projects, autosave, backups and share links
- `vendor/`: PapaParse (MIT) for CSV and SheetJS (Apache-2.0) for Excel

The page has a Content-Security-Policy that only allows files from the site itself. Inline scripts and links to other sites' scripts won't run, so put scripts in `js/` and libraries in `vendor/`.

To run the tests (Node.js 22):

```
npm install
npx playwright install chromium
npm run lint
npm test
```

To use another browser, install it with `npx playwright install firefox` and run `BROWSER=firefox npm test`. `webkit`, the engine behind Safari, works the same way.

The tests also run the exported SQL on SQLite, which comes with Node. To include the other databases, set `POSTGRES_URL` and `MYSQL_URL` to empty test databases.
