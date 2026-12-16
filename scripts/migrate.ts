

import { Pool } from "pg";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, "..");

// SCHEMA DEFINITIONS (Source of Truth)


export type ColumnType =
  | "SERIAL" | "BIGSERIAL" | "UUID"
  | "TEXT" | "VARCHAR" | "CHAR"
  | "INT" | "BIGINT" | "SMALLINT"
  | "BOOLEAN"
  | "TIMESTAMPTZ" | "TIMESTAMP"
  | "JSONB" | "JSON"
  | "NUMERIC" | "DECIMAL";

export interface ColumnDef {
  name: string;
  type: ColumnType;
  nullable?: boolean;
  default?: string;
  unique?: boolean;
  primaryKey?: boolean;
  references?: { table: string; column: string };
  check?: string;
  // Expand/contract metadata
  expandOnly?: boolean;      // Only in expand phase, dropped in contract
  contractDrop?: boolean;    // Drop this column in contract phase
  backfill?: BackfillDef;    // How to populate if adding NOT NULL column
}

export interface BackfillDef {
  // SQL expression to compute the value for each row
  expression: string;
  // Batch size for non-blocking backfill
  batchSize?: number;
  // WHERE clause to limit rows (optional)
  where?: string;
}

export interface IndexDef {
  name: string;
  table: string;
  columns: string[];
  unique?: boolean;
  concurrently?: boolean;
  where?: string;
}

export interface ConstraintDef {
  name: string;
  table: string;
  type: "CHECK" | "UNIQUE" | "FOREIGN KEY" | "PRIMARY KEY" | "EXCLUDE";
  definition: string;
  // For FK: REFERENCES table(column)
  // For CHECK: condition expression
  // For UNIQUE: column list
}

export interface TableDef {
  name: string;
  columns: ColumnDef[];
  indexes?: IndexDef[];
  constraints?: ConstraintDef[];
  // Table-level options
  ifNotExists?: boolean;
}

export interface MigrationStep {
  id: string;
  description: string;
  upSql: string;
  downSql: string;
  // Phase metadata for expand/contract
  phase: "expand" | "backfill" | "contract" | "index" | "constraint";
  // Whether this step can run concurrently with app (non-blocking)
  nonBlocking?: boolean;
}

export interface Migration {
  version: string;
  name: string;
  description: string;
  steps: MigrationStep[];
  createdAt: string;
}

// ============================================================================
// SCHEMA REGISTRY - Define your schema here as TypeScript
// ============================================================================

export const SCHEMA_TABLES: Record<string, TableDef> = {
  accounts: {
    name: "accounts",
    columns: [
      { name: "id", type: "SERIAL", primaryKey: true },
      { name: "owner_name", type: "TEXT", nullable: false },
      { name: "currency", type: "CHAR", nullable: false, default: "'INR'" },
      { name: "created_at", type: "TIMESTAMPTZ", nullable: false, default: "now()" },
      { name: "balance_minor", type: "BIGINT", nullable: false, default: "0" },
      { name: "user_id", type: "INT", nullable: true, references: { table: "users", column: "id" } },
    ],
    indexes: [
      { name: "idx_accounts_user_id", table: "accounts", columns: ["user_id"] },
    ],
  },
  transfers: {
    name: "transfers",
    columns: [
      { name: "id", type: "UUID", primaryKey: true, default: "gen_random_uuid()" },
      { name: "idempotency_key", type: "TEXT", nullable: false, unique: true },
      { name: "status", type: "TEXT", nullable: false, default: "'COMPLETED'", check: "status IN ('PENDING','COMPLETED','FAILED')" },
      { name: "created_at", type: "TIMESTAMPTZ", nullable: false, default: "now()" },
    ],
  },
  journal_entries: {
    name: "journal_entries",
    columns: [
      { name: "id", type: "BIGSERIAL", primaryKey: true },
      { name: "transfer_id", type: "UUID", nullable: false, references: { table: "transfers", column: "id" } },
      { name: "account_id", type: "INT", nullable: false, references: { table: "accounts", column: "id" } },
      { name: "direction", type: "TEXT", nullable: false, check: "direction IN ('CREDIT','DEBIT')" },
      { name: "amount_minor", type: "BIGINT", nullable: false, check: "amount_minor > 0" },
      { name: "created_at", type: "TIMESTAMPTZ", nullable: false, default: "now()" },
    ],
    indexes: [
      { name: "idx_journal_entries_account_id", table: "journal_entries", columns: ["account_id"] },
      { name: "idx_journal_entries_transfer_id", table: "journal_entries", columns: ["transfer_id"] },
    ],
  },
  risk_decision: {
    name: "risk_decision",
    columns: [
      { name: "id", type: "BIGSERIAL", primaryKey: true },
      { name: "idempotency_key", type: "TEXT", nullable: false },
      { name: "from_account_id", type: "INT", nullable: false },
      { name: "to_account_id", type: "INT", nullable: false },
      { name: "amount_minor", type: "INT", nullable: false },
      { name: "decision", type: "TEXT", nullable: false, check: "decision IN ('ALLOW','REVIEW','BLOCK')" },
      { name: "score", type: "INT", nullable: false },
      { name: "reasons", type: "JSONB", nullable: false },
      { name: "features", type: "JSONB", nullable: true },
      { name: "created_at", type: "TIMESTAMPTZ", nullable: false, default: "now()" },
    ],
  },
  reviews: {
    name: "reviews",
    columns: [
      { name: "id", type: "BIGSERIAL", primaryKey: true },
      { name: "idempotency_key", type: "TEXT", nullable: false, unique: true },
      { name: "from_account_id", type: "INT", nullable: false, references: { table: "accounts", column: "id" } },
      { name: "to_account_id", type: "INT", nullable: false, references: { table: "accounts", column: "id" } },
      { name: "amount_minor", type: "BIGINT", nullable: false, check: "amount_minor > 0" },
      { name: "decision_id", type: "BIGINT", nullable: true, references: { table: "risk_decision", column: "id" } },
      { name: "status", type: "TEXT", nullable: false, default: "'PENDING_REVIEW'", check: "status IN ('PENDING_REVIEW','APPROVED','REJECTED','COMPLETED','FAILED')" },
      { name: "failure_reason", type: "TEXT", nullable: true },
      { name: "decision_note", type: "TEXT", nullable: true },
      { name: "decided_by", type: "TEXT", nullable: true },
      { name: "created_at", type: "TIMESTAMPTZ", nullable: false, default: "now()" },
      { name: "resolved_at", type: "TIMESTAMPTZ", nullable: true },
    ],
  },
  users: {
    name: "users",
    columns: [
      { name: "id", type: "SERIAL", primaryKey: true },
      { name: "email", type: "TEXT", nullable: false, unique: true },
      { name: "password_hash", type: "TEXT", nullable: false },
      { name: "role", type: "TEXT", nullable: false, check: "role IN ('customer','reviewer')" },
      { name: "created_at", type: "TIMESTAMPTZ", nullable: false, default: "now()" },
    ],
  },
};

// ============================================================================
// SQL GENERATION UTILITIES
// ============================================================================

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function columnToSql(col: ColumnDef, tableName: string): string {
  const parts = [quoteIdent(col.name), col.type];

  if (col.primaryKey) {
    parts.push("PRIMARY KEY");
  }

  if (!col.nullable && !col.primaryKey) {
    parts.push("NOT NULL");
  }

  if (col.default !== undefined) {
    parts.push(`DEFAULT ${col.default}`);
  }

  if (col.unique) {
    parts.push("UNIQUE");
  }

  if (col.check) {
    parts.push(`CHECK (${col.check})`);
  }

  if (col.references) {
    parts.push(`REFERENCES ${quoteIdent(col.references.table)}(${quoteIdent(col.references.column)})`);
  }

  return parts.join(" ");
}

function generateCreateTable(table: TableDef): string {
  const cols = table.columns.map(c => columnToSql(c, table.name)).join(",\n  ");
  const ifNotExists = table.ifNotExists ? "IF NOT EXISTS " : "";
  return `CREATE TABLE ${ifNotExists}${quoteIdent(table.name)} (\n  ${cols}\n);`;
}

function generateAddColumn(tableName: string, col: ColumnDef): string {
  return `ALTER TABLE ${quoteIdent(tableName)} ADD COLUMN ${columnToSql(col, tableName)};`;
}

function generateDropColumn(tableName: string, columnName: string): string {
  return `ALTER TABLE ${quoteIdent(tableName)} DROP COLUMN ${quoteIdent(columnName)};`;
}

function generateAlterColumnNotNull(tableName: string, columnName: string): string {
  return `ALTER TABLE ${quoteIdent(tableName)} ALTER COLUMN ${quoteIdent(columnName)} SET NOT NULL;`;
}

function generateAlterColumnNullable(tableName: string, columnName: string): string {
  return `ALTER TABLE ${quoteIdent(tableName)} ALTER COLUMN ${quoteIdent(columnName)} DROP NOT NULL;`;
}

function generateCreateIndex(index: IndexDef): string {
  const unique = index.unique ? "UNIQUE " : "";
  const concurrently = index.concurrently ? "CONCURRENTLY " : "";
  const where = index.where ? `WHERE ${index.where}` : "";
  const cols = index.columns.map(c => quoteIdent(c)).join(", ");
  return `CREATE ${unique}INDEX ${concurrently}${quoteIdent(index.name)} ON ${quoteIdent(index.table)} (${cols}) ${where};`;
}

function generateDropIndex(indexName: string, tableName: string, concurrently = true): string {
  const concurrentlyStr = concurrently ? "CONCURRENTLY " : "";
  return `DROP INDEX ${concurrentlyStr}${quoteIdent(indexName)};`;
}

function generateAddConstraint(constraint: ConstraintDef): string {
  return `ALTER TABLE ${quoteIdent(constraint.table)} ADD CONSTRAINT ${quoteIdent(constraint.name)} ${constraint.type} (${constraint.definition});`;
}

function generateDropConstraint(tableName: string, constraintName: string): string {
  return `ALTER TABLE ${quoteIdent(tableName)} DROP CONSTRAINT ${quoteIdent(constraintName)};`;
}

// ============================================================================
// BACKFILL GENERATION
// ============================================================================

function generateBackfillSql(
  tableName: string,
  columnName: string,
  backfill: BackfillDef
): { upSql: string; downSql: string } {
  const batchSize = backfill.batchSize ?? 10000;
  const whereClause = backfill.where ? `AND ${backfill.where}` : "";

  // Non-blocking backfill using pg_sleep to avoid lock contention
  const upSql = `
-- Backfill ${quoteIdent(tableName)}.${quoteIdent(columnName)} in batches of ${batchSize}
DO $$
DECLARE
  batch_count INT := 0;
  updated_count INT;
BEGIN
  LOOP
    UPDATE ${quoteIdent(tableName)}
    SET ${quoteIdent(columnName)} = ${backfill.expression}
    WHERE ${quoteIdent(columnName)} IS NULL
    ${whereClause}
    AND ctid IN (
      SELECT ctid FROM ${quoteIdent(tableName)}
      WHERE ${quoteIdent(columnName)} IS NULL
      ${whereClause}
      LIMIT ${batchSize}
    );

    GET DIAGNOSTICS updated_count = ROW_COUNT;
    batch_count := batch_count + 1;

    -- Yield to other transactions every batch
    PERFORM pg_sleep(0.01);

    EXIT WHEN updated_count = 0;

    -- Safety limit
    EXIT WHEN batch_count > 10000;
  END LOOP;

  RAISE NOTICE 'Backfill completed: % batches, % rows updated', batch_count, batch_count * ${batchSize};
END $$;
`.trim();

  // Rollback: set column back to NULL (only for newly added columns)
  const downSql = `
-- Rollback backfill: reset column to NULL
UPDATE ${quoteIdent(tableName)} SET ${quoteIdent(columnName)} = NULL
WHERE ${quoteIdent(columnName)} IS NOT NULL
${whereClause};
`.trim();

  return { upSql, downSql };
}

// ============================================================================
// MIGRATION GENERATOR
// ============================================================================

export class MigrationGenerator {
  private currentSchema: Record<string, TableDef>;
  private targetSchema: Record<string, TableDef>;

  constructor(currentSchema: Record<string, TableDef>, targetSchema: Record<string, TableDef>) {
    this.currentSchema = currentSchema;
    this.targetSchema = targetSchema;
  }

  /**
   * Generate a migration from current schema to target schema
   * Returns ordered steps: expand → backfill → contract → indexes → constraints
   */
  generateMigration(version: string, name: string, description: string): Migration {
    const steps: MigrationStep[] = [];
    let stepCounter = 0;

    const newTables = Object.keys(this.targetSchema).filter(t => !this.currentSchema[t]);
    const droppedTables = Object.keys(this.currentSchema).filter(t => !this.targetSchema[t]);
    const commonTables = Object.keys(this.targetSchema).filter(t => this.currentSchema[t]);

    // 1. CREATE NEW TABLES (expand phase)
    for (const tableName of newTables) {
      const table = this.targetSchema[tableName];
      stepCounter++;
      steps.push({
        id: `${version}_${stepCounter}_create_${tableName}`,
        description: `Create table ${tableName}`,
        upSql: generateCreateTable(table),
        downSql: `DROP TABLE IF EXISTS ${quoteIdent(tableName)} CASCADE;`,
        phase: "expand",
        nonBlocking: false,
      });

      // Indexes for new tables
      if (table.indexes) {
        for (const index of table.indexes) {
          stepCounter++;
          steps.push({
            id: `${version}_${stepCounter}_index_${index.name}`,
            description: `Create index ${index.name} on ${tableName}`,
            upSql: generateCreateIndex(index),
            downSql: generateDropIndex(index.name, index.table),
            phase: "index",
            nonBlocking: index.concurrently ?? true,
          });
        }
      }
    }

    // 2. ADD COLUMNS (expand phase) - nullable first
    for (const tableName of commonTables) {
      const current = this.currentSchema[tableName];
      const target = this.targetSchema[tableName];
      const currentCols = new Map(current.columns.map(c => [c.name, c]));
      const targetCols = new Map(target.columns.map(c => [c.name, c]));

      // Added columns
      for (const [colName, colDef] of targetCols) {
        if (!currentCols.has(colName)) {
          // In expand phase, we ALWAYS add as nullable (even if target says NOT NULL)
          // The NOT NULL constraint comes in contract phase after backfill
          const expandColDef: ColumnDef = { ...colDef, nullable: true };
          // Remove default if it would cause issues with nullable
          if (colDef.default !== undefined && colDef.nullable === false) {
            // Keep default for expand, it helps with backfill
          }

          stepCounter++;
          steps.push({
            id: `${version}_${stepCounter}_add_column_${tableName}_${colName}`,
            description: `Add column ${colName} to ${tableName} (expand)`,
            upSql: generateAddColumn(tableName, expandColDef),
            downSql: generateDropColumn(tableName, colName),
            phase: "expand",
            nonBlocking: true, // Adding nullable column is non-blocking in Postgres 11+
          });

          // If target column is NOT NULL, schedule backfill + contract
          if (colDef.nullable === false || colDef.primaryKey) {
            if (colDef.backfill) {
              stepCounter++;
              const { upSql, downSql } = generateBackfillSql(tableName, colName, colDef.backfill);
              steps.push({
                id: `${version}_${stepCounter}_backfill_${tableName}_${colName}`,
                description: `Backfill ${colName} on ${tableName}`,
                upSql,
                downSql,
                phase: "backfill",
                nonBlocking: true, // Backfill in small batches with pg_sleep
              });
            }

            stepCounter++;
            steps.push({
              id: `${version}_${stepCounter}_not_null_${tableName}_${colName}`,
              description: `Set NOT NULL on ${colName} (contract)`,
              upSql: generateAlterColumnNotNull(tableName, colName),
              downSql: generateAlterColumnNullable(tableName, colName),
              phase: "contract",
              nonBlocking: false, // NOT NULL requires ACCESS EXCLUSIVE lock
            });
          }
        }
      }
    }

    // 3. DROP COLUMNS (contract phase)
    for (const tableName of commonTables) {
      const current = this.currentSchema[tableName];
      const target = this.targetSchema[tableName];
      const currentCols = new Map(current.columns.map(c => [c.name, c]));
      const targetCols = new Map(target.columns.map(c => [c.name, c]));

      for (const [colName, colDef] of currentCols) {
        if (!targetCols.has(colName) || colDef.contractDrop) {
          stepCounter++;
          steps.push({
            id: `${version}_${stepCounter}_drop_column_${tableName}_${colName}`,
            description: `Drop column ${colName} from ${tableName} (contract)`,
            upSql: generateDropColumn(tableName, colName),
            downSql: generateAddColumn(tableName, colDef), // Best effort rollback
            phase: "contract",
            nonBlocking: false,
          });
        }
      }
    }

    // 4. ADD INDEXES (can be concurrent)
    for (const tableName of commonTables) {
      const target = this.targetSchema[tableName];
      if (target.indexes) {
        for (const index of target.indexes) {
          stepCounter++;
          steps.push({
            id: `${version}_${stepCounter}_index_${index.name}`,
            description: `Create index ${index.name} on ${tableName}`,
            upSql: generateCreateIndex(index),
            downSql: generateDropIndex(index.name, index.table),
            phase: "index",
            nonBlocking: index.concurrently ?? true,
          });
        }
      }
    }

    // 5. ADD CONSTRAINTS
    for (const tableName of commonTables) {
      const target = this.targetSchema[tableName];
      if (target.constraints) {
        for (const constraint of target.constraints) {
          stepCounter++;
          steps.push({
            id: `${version}_${stepCounter}_constraint_${constraint.name}`,
            description: `Add constraint ${constraint.name} on ${tableName}`,
            upSql: generateAddConstraint(constraint),
            downSql: generateDropConstraint(constraint.table, constraint.name),
            phase: "constraint",
            nonBlocking: constraint.type === "CHECK" || constraint.type === "UNIQUE",
          });
        }
      }
    }

    // 6. DROP TABLES (contract phase)
    for (const tableName of droppedTables) {
      stepCounter++;
      const table = this.currentSchema[tableName];
      steps.push({
        id: `${version}_${stepCounter}_drop_table_${tableName}`,
        description: `Drop table ${tableName} (contract)`,
        upSql: `DROP TABLE ${quoteIdent(tableName)} CASCADE;`,
        downSql: generateCreateTable(table),
        phase: "contract",
        nonBlocking: false,
      });
    }

    return {
      version,
      name,
      description,
      steps,
      createdAt: new Date().toISOString(),
    };
  }
}

// ============================================================================
// MIGRATION RUNNER
// ============================================================================

export interface MigrationRunnerOptions {
  databaseUrl: string;
  dryRun?: boolean;
  direction?: "up" | "down";
  startFromStep?: string;
  stopAtStep?: string;
  verbose?: boolean;
}

export class MigrationRunner {
  private pool: Pool;
  private options: MigrationRunnerOptions;

  constructor(options: MigrationRunnerOptions) {
    this.options = options;
    this.pool = new Pool({ connectionString: options.databaseUrl, max: 1 });
  }

  async run(migration: Migration): Promise<{ success: boolean; executedSteps: string[]; errors: string[] }> {
    const executedSteps: string[] = [];
    const errors: string[] = [];
    const direction = this.options.direction ?? "up";
    const steps = direction === "up" ? migration.steps : [...migration.steps].reverse();

    console.log(`\n=== Migration ${migration.version}: ${migration.name} (${direction}) ===`);
    console.log(`Description: ${migration.description}`);
    console.log(`Steps: ${steps.length}`);
    console.log(`Dry run: ${this.options.dryRun ? "YES" : "NO"}\n`);

    let started = !this.options.startFromStep;

    for (const step of steps) {
      if (this.options.startFromStep && step.id === this.options.startFromStep) {
        started = true;
      }
      if (!started) continue;

      if (this.options.stopAtStep && step.id === this.options.stopAtStep) {
        console.log(`\n[STOP] Reached stop step: ${step.id}`);
        break;
      }

      const sql = direction === "up" ? step.upSql : step.downSql;
      const phaseLabel = `[${step.phase.toUpperCase()}]${step.nonBlocking ? " (non-blocking)" : ""}`;

      console.log(`\n${phaseLabel} Step: ${step.id}`);
      console.log(`  Description: ${step.description}`);

      if (this.options.verbose) {
        console.log(`  SQL:\n${sql.split("\n").map(l => "    " + l).join("\n")}`);
      }

      if (this.options.dryRun) {
        console.log(`  [DRY RUN] Would execute step`);
        executedSteps.push(step.id);
        continue;
      }

      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("COMMIT");
        console.log(`  ✓ Executed successfully`);
        executedSteps.push(step.id);
      } catch (error) {
        await client.query("ROLLBACK");
        const msg = error instanceof Error ? error.message : String(error);
        console.log(`  ✗ FAILED: ${msg}`);
        errors.push(`${step.id}: ${msg}`);
        break;
      } finally {
        client.release();
      }
    }

    console.log(`\n=== Migration ${direction === "up" ? "complete" : "rollback"} ===`);
    console.log(`Executed: ${executedSteps.length}/${steps.length} steps`);
    if (errors.length > 0) {
      console.log(`Errors: ${errors.length}`);
    }

    await this.pool.end();

    return { success: errors.length === 0, executedSteps, errors };
  }
}

// ============================================================================
// CLI INTERFACE
// ============================================================================

function printUsage(): void {
  console.log(`
Usage: tsx scripts/migrate.ts <command> [options]

Commands:
  generate <version> <name> <description>  Generate migration file from schema diff
  run <migration-file>                     Execute migration (or rollback with --down)
  list                                     List generated migration files
  diff                                     Show schema differences

Options:
  --dry-run              Show SQL without executing
  --down                 Run rollback (down migration)
  --start-from <step>    Start from specific step ID
  --stop-at <step>       Stop at specific step ID
  --verbose              Show full SQL for each step
  --db-url <url>         Database URL (default: DATABASE_URL env var)

Examples:
  # Generate migration for adding a column
  tsx scripts/migrate.ts generate 013_add_email_verified "Add email_verified to users" "Add email verification tracking"

  # Run migration (dry run first)
  tsx scripts/migrate.ts run migrations/013_add_email_verified.json --dry-run
  tsx scripts/migrate.ts run migrations/013_add_email_verified.json

  # Rollback
  tsx scripts/migrate.ts run migrations/013_add_email_verified.json --down
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === "--help" || command === "-h") {
    printUsage();
    process.exit(0);
  }

  const databaseUrl = process.env.DATABASE_URL_DIRECT;
  if (!databaseUrl && (command === "run")) {
    console.error("ERROR: DATABASE_URL environment variable required for 'run' command");
    process.exit(1);
  }

  // Parse options
  const startFromIdx = args.indexOf("--start-from");
  const stopAtIdx = args.indexOf("--stop-at");

  const options: MigrationRunnerOptions = {
    databaseUrl: databaseUrl ?? "",
    dryRun: args.includes("--dry-run"),
    direction: args.includes("--down") ? "down" : "up",
    startFromStep: startFromIdx >= 0 ? args[startFromIdx + 1] : undefined,
    stopAtStep: stopAtIdx >= 0 ? args[stopAtIdx + 1] : undefined,
    verbose: args.includes("--verbose"),
  };

  const migrationsDir = join(PROJECT_ROOT, "migrations");
  if (!existsSync(migrationsDir)) {
    mkdirSync(migrationsDir, { recursive: true });
  }

  switch (command) {
    case "generate": {
      const version = args[1];
      const name = args[2];
      const description = args[3];
      // Optional: --table <table> --column <name> --type <type> --not-null --default <val>
      const tableArg = args[args.indexOf("--table") + 1];
      const columnArg = args[args.indexOf("--column") + 1];
      const typeArg = args[args.indexOf("--type") + 1];
      const notNullArg = args.includes("--not-null");
      const defaultArg = args[args.indexOf("--default") + 1];

      if (!version || !name || !description) {
        console.error("ERROR: generate requires <version> <name> <description>");
        printUsage();
        process.exit(1);
      }

      let migration: Migration;

      // Mode 1: Single column addition (--table --column --type)
      if (tableArg && columnArg && typeArg) {
        const table = SCHEMA_TABLES[tableArg];
        if (!table) {
          console.error(`ERROR: Table "${tableArg}" not found in SCHEMA_TABLES`);
          process.exit(1);
        }

        const colDef: ColumnDef = {
          name: columnArg,
          type: typeArg as ColumnType,
          nullable: !notNullArg,
          default: defaultArg,
        };

        // Build migration manually for single column
        const steps: MigrationStep[] = [];
        let stepNum = 0;

        // EXPAND: Add column as nullable (even if --not-null, we add nullable first)
        stepNum++;
        const expandCol = { ...colDef, nullable: true };
        steps.push({
          id: `${version}_${stepNum}_add_column_${tableArg}_${columnArg}`,
          description: `Add column ${columnArg} to ${tableArg} (expand)`,
          upSql: generateAddColumn(tableArg, expandCol),
          downSql: generateDropColumn(tableArg, columnArg),
          phase: "expand",
          nonBlocking: true,
        });

        // BACKFILL if NOT NULL
        if (notNullArg) {
          stepNum++;
          const backfillExpr = defaultArg ?? "NULL";
          const { upSql, downSql } = generateBackfillSql(tableArg, columnArg, {
            expression: backfillExpr,
            batchSize: 10000
          });
          steps.push({
            id: `${version}_${stepNum}_backfill_${tableArg}_${columnArg}`,
            description: `Backfill ${columnArg} on ${tableArg}`,
            upSql,
            downSql,
            phase: "backfill",
            nonBlocking: true,
          });

          stepNum++;
          steps.push({
            id: `${version}_${stepNum}_not_null_${tableArg}_${columnArg}`,
            description: `Set NOT NULL on ${columnArg} (contract)`,
            upSql: generateAlterColumnNotNull(tableArg, columnArg),
            downSql: generateAlterColumnNullable(tableArg, columnArg),
            phase: "contract",
            nonBlocking: false,
          });
        }

        migration = { version, name, description, steps, createdAt: new Date().toISOString() };
      }
      // Mode 2: Full schema diff (original behavior)
      else {
        const generator = new MigrationGenerator({}, SCHEMA_TABLES);
        migration = generator.generateMigration(version, name, description);
      }

      const filename = `${version}_${name.toLowerCase().replace(/\s+/g, "_")}.json`;
      const filepath = join(migrationsDir, filename);

      writeFileSync(filepath, JSON.stringify(migration, null, 2));
      console.log(`Generated migration: ${filepath}`);
      console.log(`Steps: ${migration.steps.length}`);

      const phases = migration.steps.reduce((acc, s) => {
        acc[s.phase] = (acc[s.phase] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);
      console.log(`Phases: ${Object.entries(phases).map(([p, c]) => `${p}=${c}`).join(", ")}`);
      break;
    }

    case "run": {
      const migrationFile = args[1];
      if (!migrationFile) {
        console.error("ERROR: run requires <migration-file>");
        printUsage();
        process.exit(1);
      }

      // Support both "013_email_verified" and "migrations/013_email_verified.json"
      let filepath: string;
      if (migrationFile.includes("/") || migrationFile.includes("\\")) {
        // User provided a path (relative or absolute)
        filepath = migrationFile.endsWith(".json") ? migrationFile : `${migrationFile}.json`;
        // Resolve relative to cwd
        filepath = join(process.cwd(), filepath);
      } else {
        // Just a filename - look in migrationsDir
        filepath = join(migrationsDir, migrationFile.endsWith(".json") ? migrationFile : `${migrationFile}.json`);
      }

      if (!existsSync(filepath)) {
        console.error(`ERROR: Migration file not found: ${filepath}`);
        process.exit(1);
      }

      const migration: Migration = JSON.parse(readFileSync(filepath, "utf-8"));
      const runner = new MigrationRunner(options);
      const result = await runner.run(migration);

      process.exit(result.success ? 0 : 1);
    }

    case "list": {
      const files = existsSync(migrationsDir)
        ? require("fs").readdirSync(migrationsDir).filter(f => f.endsWith(".json")).sort()
        : [];
      console.log("Generated migrations:");
      for (const f of files) {
        const m: Migration = JSON.parse(readFileSync(join(migrationsDir, f), "utf-8"));
        console.log(`  ${f} - ${m.version}: ${m.name} (${m.steps.length} steps)`);
      }
      break;
    }

    case "diff": {
      // Connect to DB and compare actual schema vs SCHEMA_TABLES
      console.log("Schema diff not yet implemented - connect to DB and compare information_schema");
      break;
    }

    default:
      console.error(`Unknown command: ${command}`);
      printUsage();
      process.exit(1);
  }
}

main().catch(console.error);