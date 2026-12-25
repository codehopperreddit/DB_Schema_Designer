# DB Schema Designer

Web-based Database Schema Design and Modeling Tool 

Available here: https://codehopperreddit.github.io/DB_Schema_Designer

# Features

- Create and manage tables: Add, edit, and delete database tables
- Define columns: Specify column names, data types, and constraints (primary key, foreign key, not null)
- Create relationships: Establish foreign key relationships between tables with visual connections
- Drag and position: Arrange your schema visually by dragging tables
- Color coding: Assign different colors to tables for better organization
- Autosave: Your work is kept in this browser, so a refresh doesn't lose it
- Projects: Keep several named schemas and switch between them
- Backups: Older versions are kept while you edit and before an import or clear, and can be restored
- Share links: Send a schema as a link. It is packed into the link itself, so nothing is uploaded
- Export/Import: Save your work as JSON and reload it later, or export SQL for PostgreSQL or MySQL
- Zoom controls: Adjust the canvas view for better visibility

# How to Use

- Create tables with the "New Table" button
- Add columns using the "Add Column" button on each table
- Create relationships by marking columns as foreign keys
- Arrange your schema by dragging tables around the canvas
- Export your work using the Export button 
- Rename the project at the top of the sidebar, and use Projects to start or open another

Projects and backups stay in one browser on one device. Export a project as JSON to keep a copy elsewhere.

# Standout Features: 

## "Import CSV/Excel" Button 
 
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

# Development

The app is a static site: open `index.html` or serve the folder. There is no build step.

To run the tests (Node.js 22):

```
npm install
npx playwright install chromium
npm test
```

To also run the exported SQL on real databases, set `POSTGRES_URL` and `MYSQL_URL` to empty test databases.
