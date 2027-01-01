import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Read the hosted ledger rather than replaying this archive's renamed migrations.
// This command prepares a local release and runs a dry run; it never pushes SQL.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = process.argv.slice(2);
if (!files.length || files.some((name) => !/^\d{12,14}_[a-zA-Z0-9_]+\.sql$/.test(name))) {
  throw new Error('Pass explicit migration filenames from supabase/migrations.');
}
if (readFileSync(join(root, 'supabase/.temp/project-ref'), 'utf8').trim() !== 'anlkjdlixiwespogdozf') {
  throw new Error('The linked Supabase project is not Fitness World.');
}
for (const name of files) {
  if (!existsSync(join(root, 'supabase/migrations', name))) throw new Error(`Missing migration: ${name}`);
}
mkdirSync(join(root, 'tmp'), { recursive: true });
const target = mkdtempSync(join(root, 'tmp/hosted-release-'));
mkdirSync(join(target, 'supabase/migrations'), { recursive: true });
cpSync(join(root, 'supabase/.temp'), join(target, 'supabase/.temp'), { recursive: true });
if (existsSync(join(root, 'supabase/config.toml'))) {
  cpSync(join(root, 'supabase/config.toml'), join(target, 'supabase/config.toml'));
}
const run = (args) => execFileSync('supabase', [...args, '--workdir', target], { stdio: 'inherit' });
run(['migration', 'fetch', '--remote']);
const recorded = new Set(readdirSync(join(target, 'supabase/migrations')).map((name) => name.split('_')[0]));
for (const name of files) {
  if (recorded.has(name.split('_')[0])) throw new Error(`Version already recorded remotely: ${name}`);
  cpSync(join(root, 'supabase/migrations', name), join(target, 'supabase/migrations', name));
}
run(['db', 'push', '--remote', '--dry-run']);
console.log(`Prepared release directory: ${target}`);
console.log('Review the pending list, backup and rehearsal before pushing from this directory.');
