import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './src/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runMigrations() {
  console.log('--- Starting Database Migration ---');
  const migrationFilePath = path.join(__dirname, 'migrations', '001_init.sql');

  try {
    console.log(`Reading migration file: ${migrationFilePath}`);
    const sql = await fs.readFile(migrationFilePath, 'utf-8');

    console.log('Executing migration SQL...');
    await pool.query(sql);

    console.log(' Migration 001_init.sql applied successfully!');
  } catch (error) {
    console.error(' Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await pool.end();
    console.log('Database connection pool closed.');
  }
}

runMigrations();
