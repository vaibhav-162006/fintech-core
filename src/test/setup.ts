import { Pool } from 'pg';
import 'dotenv/config';

export const testPool = new Pool({
  connectionString: process.env.TEST_DATABASE_URL || 'postgresql://postgres:ved@localhost:5433/fintech',
});

beforeAll(async () => {
  await testPool.query(`
    TRUNCATE journal_entries, transfers, accounts, risk_decisions, reviews, users RESTART IDENTITY CASCADE;
  `);
});

afterAll(async () => {
  await testPool.end();
});
