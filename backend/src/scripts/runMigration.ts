import { createHash } from "node:crypto";
import dotenv from "dotenv";
import { readdir, readFile } from "node:fs/promises";
import postgres from "postgres";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const migrationsDirectory = path.resolve(scriptDirectory, "../../../supabase/migrations");
dotenv.config({ path: path.resolve(scriptDirectory, "../../../.env"), quiet: true });

const databaseUrl = process.env.DATABASE_URL;
const LOCK_QUERY = "select pg_advisory_lock(hashtextextended('fitness-world-gymos-migrations', 0))";
const UNLOCK_QUERY = "select pg_advisory_unlock(hashtextextended('fitness-world-gymos-migrations', 0))";
const MIGRATION_NAME_RE = /^\d{12}_[a-z0-9_]+\.sql$/;

type MigrationFile = { filename: string; sql: string; checksum: string };
type MigrationOptions = { dryRun: boolean; throughFilename?: string; adoptThrough?: string };

function resolveSslMode(url: string): "require" | false {
  const mode = process.env.DATABASE_SSL_MODE ?? "require";
  if (mode === "require") return "require";
  if (mode !== "disable") throw new Error("DATABASE_SSL_MODE must be require or disable.");

  const hostname = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!new Set(["localhost", "127.0.0.1", "::1"]).has(hostname)) {
    throw new Error("DATABASE_SSL_MODE=disable is allowed only for localhost connections.");
  }
  return false;
}

function parseOptions(args: string[]): MigrationOptions {
  if (args.length === 0) return { dryRun: false };
  if (args.length === 1 && args[0] === "--dry-run") return { dryRun: true };
  if (args.length === 2 && args[0] === "--adopt-through") {
    return { dryRun: false, adoptThrough: args[1] };
  }
  if (args.length === 1 && args[0] && !args[0].startsWith("-")) {
    return { dryRun: false, throughFilename: args[0] };
  }
  throw new Error("Usage: npm run migrate [-- --dry-run | <filename> | --adopt-through <filename>]");
}

async function loadMigrations(): Promise<MigrationFile[]> {
  const entries = await readdir(migrationsDirectory, { withFileTypes: true });
  const filenames = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort();

  if (filenames.some((filename) => !MIGRATION_NAME_RE.test(filename))) {
    throw new Error("Migration directory contains an invalid SQL filename; use YYYYMMDDNNNN_lowercase_name.sql.");
  }

  return Promise.all(filenames.map(async (filename) => {
    const contents = await readFile(path.join(migrationsDirectory, filename), "utf8");
    return {
      filename,
      sql: contents,
      checksum: createHash("sha256").update(contents).digest("hex"),
    };
  }));
}

function migrationErrorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "unknown";
}

async function main(): Promise<void> {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required. Keep the database password in the environment, never in source.");
  }

  const options = parseOptions(process.argv.slice(2));
  const migrations = await loadMigrations();
  if (migrations.length === 0) throw new Error("No SQL migrations were found.");

  const targetFilename = options.adoptThrough ?? options.throughFilename;
  if (targetFilename && (!MIGRATION_NAME_RE.test(targetFilename) || !migrations.some(({ filename }) => filename === targetFilename))) {
    throw new Error("The requested migration filename was not found in supabase/migrations.");
  }

  const sql = postgres(databaseUrl, { ssl: resolveSslMode(databaseUrl), max: 1, connect_timeout: 10, onnotice: () => undefined });
  let lockAcquired = false;

  try {
    await sql.unsafe(LOCK_QUERY);
    lockAcquired = true;

    const [state] = await sql`
      select
        to_regclass('gymos_meta.schema_migrations') as ledger,
        exists (
          select 1
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public'
            and c.relname in (
              'members', 'payment_receipts', 'renewal_history', 'attendance',
              'gym_closures', 'system_settings', 'whatsapp_sessions', 'member_latest_attendance'
            )
            and c.relkind in ('r', 'p', 'v', 'm')
        ) as has_gymos_tables
    `;
    const ledgerExists = state?.ledger != null;
    if (!ledgerExists && state?.has_gymos_tables && !options.adoptThrough) {
      throw new Error(
        "This database already has GymOS tables but no migration ledger. Inspect its schema, back up the database, then explicitly adopt the last verified migration with --adopt-through <filename>.",
      );
    }

    if (options.adoptThrough) {
      if (ledgerExists) throw new Error("Cannot adopt migrations because a migration ledger already exists.");
      if (!state?.has_gymos_tables) throw new Error("Adoption is only for an existing GymOS schema; use the normal migration command on an empty database.");
      const baseline = migrations.filter(({ filename }) => filename <= options.adoptThrough!);
      await sql.begin(async (transaction) => {
        await createLedger(transaction);
        for (const migration of baseline) {
          await transaction`
            insert into gymos_meta.schema_migrations (filename, checksum, execution_ms, applied_by)
            values (${migration.filename}, ${migration.checksum}, 0, current_user)
          `;
        }
      });
      console.info(`Recorded ${baseline.length} verified migration checksums through ${options.adoptThrough}; no SQL was executed.`);
      return;
    }

    if (!ledgerExists && !options.dryRun) {
      await sql.begin(async (transaction) => createLedger(transaction));
    }

    const appliedRows = ledgerExists
      ? await sql<{ filename: string; checksum: string }[]>`
          select filename, checksum
          from gymos_meta.schema_migrations
          order by filename
        `
      : [];
    const applied = new Map(appliedRows.map((row) => [row.filename, row.checksum]));
    const migrationByName = new Map(migrations.map((migration) => [migration.filename, migration]));

    for (const [filename, checksum] of applied) {
      const migration = migrationByName.get(filename);
      if (!migration) throw new Error(`Applied migration ${filename} is missing from the source directory.`);
      if (migration.checksum !== checksum) throw new Error(`Checksum mismatch for applied migration ${filename}; restore the recorded SQL or create a new migration.`);
    }

    const latestApplied = [...applied.keys()].sort().at(-1);
    if (latestApplied && migrations.some(({ filename }) => filename < latestApplied && !applied.has(filename))) {
      throw new Error("The migration ledger has a gap before its latest applied entry; reconcile it before applying more migrations.");
    }

    const selected = migrations.filter(({ filename }) => !targetFilename || filename <= targetFilename);
    const pending = selected.filter(({ filename }) => !applied.has(filename));
    if (options.dryRun) {
      console.info(pending.length ? `Pending migrations (${pending.length}):` : "Database is up to date.");
      for (const migration of pending) console.info(`  ${migration.filename}`);
      return;
    }

    for (const migration of pending) {
      const startedAt = performance.now();
      try {
        await sql.begin(async (transaction) => {
          await transaction.unsafe(migration.sql);
          await transaction`
            insert into gymos_meta.schema_migrations (filename, checksum, execution_ms, applied_by)
            values (${migration.filename}, ${migration.checksum}, ${Math.max(0, Math.round(performance.now() - startedAt))}, current_user)
          `;
        });
        console.info(`Applied ${migration.filename}`);
      } catch (error) {
        console.error(`Migration ${migration.filename} failed (${migrationErrorCode(error)}). Its transaction was rolled back; inspect the SQL before retrying.`);
        process.exitCode = 1;
        return;
      }
    }

    if (pending.length === 0) console.info("Database is up to date.");
  } finally {
    if (lockAcquired) await sql.unsafe(UNLOCK_QUERY).catch(() => undefined);
    await sql.end();
  }
}

async function createLedger(transaction: postgres.TransactionSql): Promise<void> {
  await transaction.unsafe("create schema if not exists gymos_meta");
  await transaction.unsafe("revoke all on schema gymos_meta from public");
  await transaction.unsafe(`
    create table if not exists gymos_meta.schema_migrations (
      filename text primary key check (filename ~ '^[0-9]{12}_[a-z0-9_]+[.]sql$'),
      checksum text not null check (checksum ~ '^[0-9a-f]{64}$'),
      applied_at timestamptz not null default now(),
      execution_ms integer not null check (execution_ms >= 0),
      applied_by text not null default current_user
    )
  `);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown migration runner error";
  console.error(`Migration runner stopped: ${message}`);
  process.exitCode = 1;
});
