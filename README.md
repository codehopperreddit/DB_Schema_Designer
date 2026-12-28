# DB Schema Designer

Web-based Database Schema Design and Modeling Tool 

Available here: https://codehopperreddit.github.io/DB_Schema_Designer

# Features

- Create and manage tables: Add, edit, and delete database tables
- Define columns: Specify column names, data types, and constraints (primary key, foreign key, not null)
- Create relationships: Establish foreign key relationships between tables with visual connections
- Edit in place: Click a column's name or type to change it, double-click a table's name to rename it, and drag a column by its handle to reorder it
- Right-click menu: Rename, duplicate or delete a table, column or relationship
- Foreign key checks: Get a warning when a link points at a column that isn't a key, or when the types differ
- Drag and position: Arrange your schema visually by dragging tables
- Color coding: Assign different colors to tables for better organization
- Autosave: Your work is kept in this browser, so a refresh doesn't lose it
- Projects: Keep several named schemas and switch between them
- Backups: Older versions are kept while you edit and before an import or clear, and can be restored
- Share links: Send a schema as a link. It is packed into the link itself, so nothing is uploaded
- Export/Import: Save your work as JSON and reload it later, or export SQL for PostgreSQL or MySQL
- Zoom controls: Adjust the canvas view for better visibility
- Dark mode: Follows your system, or switch it at the top right
- Small screens: The sidebar and toolbar fold away on phones
- Keyboard: Everything can be reached with Tab. Select a table, then move it with the arrow keys, or faster with Shift

# Privacy

Everything runs in your browser. The schemas you draw and the spreadsheets you import are not uploaded anywhere.

# How to Use

- Create tables with the "New table" button
- Add columns using the "Add column" button on each table
- Create relationships by marking columns as foreign keys
- Arrange your schema by dragging tables around the canvas
- Export your work using the Export button 
- Rename the project at the top of the sidebar, and use Projects to start or open another

Projects and backups stay in one browser on one device. Export a project as JSON to keep a copy elsewhere.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| N | New table |
| C | Add a column to the selected table |
| F2 | Rename the selected table or focused column |
| Ctrl+D or Cmd+D | Duplicate the selected table or focused column |
| Alt+Up, Alt+Down | Move the focused column |
| Delete or Backspace | Delete the selected table or relationship, or the focused column |
| Enter | Save the open table or column dialog |

# Standout Features: 

## "Import spreadsheet" Button 
 
### Intelligent File Processing:
- Supports both CSV and Excel (.xlsx, .xls) formats
- Automatically extracts headers to use as column names
- Shows a preview of your data for verification


## Smart Data Type Inference:

- Automatically detects appropriate database types based on the data
- Identifies ID columns and primary keys
- Detects numeric, date, boolean, and text data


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

Only `tables`, each table's `name`, and each column's `name` and `type` are required. Exported files also list the foreign keys under `relationships`, which is optional when importing.

# Development

The app is a static site: open `index.html` or serve the folder. There is no build step.

- `index.html`: the page, its styles and its dialogs
- `js/schema.js`: checking schema files and generating SQL, with no page access
- `js/app.js`: the canvas, dialogs and file import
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

To also run the exported SQL on real databases, set `POSTGRES_URL` and `MYSQL_URL` to empty test databases.
