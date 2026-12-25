# DB Schema Designer

Web-based Database Schema Design and Modeling Tool 

Available here: https://codehopperreddit.github.io/DB_Schema_Designer

# Features

- Create and manage tables: Add, edit, and delete database tables
- Define columns: Specify column names, data types, and constraints (primary key, foreign key, not null)
- Create relationships: Establish foreign key relationships between tables with visual connections
- Drag and position: Arrange your schema visually by dragging tables
- Color coding: Assign different colors to tables for better organization
- Autosave: Your schema is kept in this browser, so a refresh doesn't lose it
- Undo and redo: Step back and forward through your changes, with Ctrl+Z and Ctrl+Shift+Z
- Templates: Start from an online shop, a blog or a booking system
- Export: Save your work as JSON or [DBML](https://dbml.dbdiagram.io/docs), or export SQL for PostgreSQL or MySQL
- Import: Paste JSON, DBML or SQL. SQL can come from PostgreSQL, MySQL, SQLite or SQL Server, including database dumps
- AI help: Copy a prompt for any AI assistant and paste its answer back. The page itself sends nothing
- Zoom controls: Adjust the canvas view for better visibility

# How to Use

- Create tables with the "New Table" button
- Add columns using the "Add Column" button on each table
- Create relationships by marking columns as foreign keys
- Arrange your schema by dragging tables around the canvas
- Export your work using the Export button 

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
