// Executed only by the fresh Unix-socket accounting-flow runner; never ambient DB.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import pg from 'pg';
import { amendmentSchema, amendmentHistory } from '../../../artifacts/api-server/src/services/accountingDocuments/amendments.ts';
import { fingerprintDatabase, assertSameFingerprint } from '../../accounting-flow/database-fingerprint.mjs';

const socket = process.env.ACCOUNTING_FLOW_TEST_SOCKET ?? '';
if (!/^\/tmp\/ledgerly-accounting-flow-tests-[A-Za-z0-9]{6}\/socket$/.test(socket))
  throw Error('Fresh disposable accounting socket required');
const directory = path.dirname(socket);
if (realpathSync(socket) !== socket || realpathSync(directory) !== directory)
  throw Error('Disposable target must not use symlinks');
const admin = new pg.Client({ host: socket, port: 55441, user: 'w03_bootstrap',
  database: 'ledgerly_accounting_flow_test', password: '', ssl: false, options: '-c timezone=UTC' });
let connected = false;
before(async () => {
  await admin.connect(); connected = true;
  const { rows: [identity] } = await admin.query(`SELECT current_database() database,
    current_user actor, inet_server_addr() address, current_setting('data_directory') directory`);
  assert.deepEqual(identity, { database: 'ledgerly_accounting_flow_test', actor: 'w03_bootstrap',
    address: null, directory: path.join(directory, 'data') });
});
after(async () => { if (connected) await admin.end(); });

async function restricted() {
  await admin.query('SET LOCAL ROLE ledgerly_api');
  const { rows: [flags] } = await admin.query(`SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,
    pg_has_role(current_user,'ledgerly_canonical_owner','MEMBER') owner_member
    FROM pg_roles WHERE rolname=current_user`);
  assert.ok(flags); assert.ok(Object.values(flags).every(value => value === false));
}
async function unchangedAfterRollback(action) {
  const before = await fingerprintDatabase(admin);
  try { await admin.query('BEGIN'); await action(); }
  finally { await admin.query('ROLLBACK'); }
  assertSameFingerprint(before, await fingerprintDatabase(admin));
}
const original = { id: 'a0000000-0000-4000-8000-000000000001', revision: 'original',
  status: 'posted', source: { issue_date: '2026-10-01' } };

for (const missing of ['accounting_document_amendments', 'accounting_document_amendment_heads']) {
  test(`real PostgreSQL: missing ${missing} fails closed without repair or evidence changes`, async () => {
    await unchangedAfterRollback(async () => {
      await admin.query(`ALTER TABLE ${missing} RENAME TO partial_schema_held_table`);
      await restricted();
      for (const read of [() => amendmentSchema(admin), () => amendmentHistory(admin, original.id, original)])
        await assert.rejects(read, error => error.code === 'CORRECTION_SCHEMA_INCOMPLETE' && error.status === 503);
      assert.equal((await admin.query('SELECT to_regclass($1) present', ['public.' + missing])).rows[0].present, null);
      await assert.rejects(() => admin.query(`CREATE TABLE ${missing}(id uuid)`), error => error.code === '42501');
    });
  });
}

test('real PostgreSQL: absent amendment pair preserves original projection and does not create tables', async () => {
  await unchangedAfterRollback(async () => {
    await admin.query('ALTER TABLE accounting_document_amendment_heads RENAME TO partial_schema_held_heads');
    await admin.query('ALTER TABLE accounting_document_amendments RENAME TO partial_schema_held_amendments');
    await restricted();
    assert.equal(await amendmentSchema(admin), false);
    const result = await amendmentHistory(admin, original.id, original);
    assert.equal(result.available, false); assert.equal(result.current, original);
    assert.deepEqual(result.rows, []);
    const { rows: [tables] } = await admin.query(`SELECT to_regclass('public.accounting_document_amendments') amendments,
      to_regclass('public.accounting_document_amendment_heads') heads`);
    assert.deepEqual(tables, { amendments: null, heads: null });
  });
});

test('real PostgreSQL: every missing, mistyped or nullable amendment column blocks projection', async () => {
  const relations = ['accounting_document_amendments','accounting_document_amendment_heads'];
  const { rows } = await admin.query(`SELECT c.relname, a.attname, format_type(a.atttypid,a.atttypmod) AS type
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
    WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1)
      AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`,[relations]);
  assert.equal(rows.length,26);
  const unavailable = error => error.code === 'CORRECTION_SCHEMA_INCOMPLETE' && error.status === 503;
  await unchangedAfterRollback(async () => {
    for (const {relname,attname,type} of rows) {
      assert.ok(relations.includes(relname) && /^[a-z_]+$/.test(attname));
      await admin.query('SAVEPOINT column_rehearsal');
      await admin.query(`ALTER TABLE public.${relname} RENAME COLUMN ${attname} TO rehearsal_held`);
      await restricted();
      await assert.rejects(()=>amendmentHistory(admin,original.id,original),unavailable);
      await admin.query('RESET ROLE');
      await admin.query(`ALTER TABLE public.${relname} ADD COLUMN ${attname} boolean NOT NULL DEFAULT false`);
      await restricted();
      await assert.rejects(()=>amendmentHistory(admin,original.id,original),unavailable);
      await admin.query('RESET ROLE');
      await admin.query(`ALTER TABLE public.${relname} DROP COLUMN ${attname}`);
      await admin.query(`ALTER TABLE public.${relname} ADD COLUMN ${attname} ${type}`);
      await restricted();
      await assert.rejects(()=>amendmentHistory(admin,original.id,original),unavailable);
      await admin.query('ROLLBACK TO SAVEPOINT column_rehearsal');
      await admin.query('RELEASE SAVEPOINT column_rehearsal');
    }
    assert.equal(await amendmentSchema(admin),true);
  });
});

test('correction reads require each installed append-only and head guard to fire on replica and ordinary writes', async () => {
  const guards = {
    accounting_document_amendments:['accounting_amendment_immutable','accounting_amendment_no_truncate'],
    accounting_document_amendment_heads:['accounting_amendment_head_guard','accounting_amendment_head_no_truncate'],
  };
  await unchangedAfterRollback(async () => {
    for (const [table,triggers] of Object.entries(guards)) {
      for (const trigger of triggers) {
        for (const mode of ['DISABLE','ENABLE','ENABLE REPLICA']) {
          await admin.query('SAVEPOINT guard_rehearsal');
          await admin.query(`ALTER TABLE public.${table} ${mode} TRIGGER ${trigger}`);
          await restricted();
          await assert.rejects(()=>amendmentSchema(admin),{code:'CORRECTION_SCHEMA_INCOMPLETE'});
          await admin.query('ROLLBACK TO SAVEPOINT guard_rehearsal');
          await admin.query('RELEASE SAVEPOINT guard_rehearsal');
        }
      }
    }
    assert.equal(await amendmentSchema(admin),true);
  });
});

test('real PostgreSQL: failed transactional DDL rolls back prior rename and all original evidence', async () => {
  await unchangedAfterRollback(async () => {
    await admin.query('ALTER TABLE accounting_document_amendments RENAME TO partial_schema_held_amendments');
    await assert.rejects(() => admin.query('ALTER TABLE public.partial_schema_table_does_not_exist ADD COLUMN id uuid'),
      error => error.code === '42P01');
  });
});

test('real PostgreSQL: complete amendment schema remains readable under restricted runtime role', async () => {
  await unchangedAfterRollback(async () => {
    await restricted();
    assert.equal(await amendmentSchema(admin), true);
    const result = await amendmentHistory(admin, original.id, original);
    assert.equal(result.available, true); assert.equal(result.current, original);
    assert.deepEqual(result.rows, []);
  });
});

test('real PostgreSQL: repeated overlay installation refuses the nonempty disposable schema without changes', async () => {
  // Dynamic source import preserves schema.mjs's repository-root calculation
  // when this test itself is bundled into generated-artifacts by the runner.
  const moduleUrl = pathToFileURL(path.join(process.cwd(), 'tools/accounting-flow/schema.mjs')).href;
  const { installSchema } = await import(moduleUrl);
  const sql = readFileSync(path.join(process.cwd(), 'lib/db/migrations/accounting-document-amendments.review.sql'), 'utf8');
  const before = await fingerprintDatabase(admin);
  for (const includeAmendments of [false, true]) {
    await assert.rejects(() => installSchema(admin, sql, { includeAmendments }),
      /restricted to a newly created empty disposable database/);
    assertSameFingerprint(before, await fingerprintDatabase(admin));
  }
});

test('real PostgreSQL: object-only public schemas cannot bypass the empty-database gate', async () => {
  const database = 'ledgerly_migration_empty_gate_test';
  await admin.query(`CREATE DATABASE ${database}`);
  const candidate = new pg.Client({ host: socket, port: 55441, user: 'w03_bootstrap',
    database, password: '', ssl: false, options: '-c timezone=UTC' });
  try {
    await candidate.connect();
    const { installSchema } = await import(pathToFileURL(path.join(process.cwd(), 'tools/accounting-flow/schema.mjs')).href);
    for (const ddl of [
      'CREATE VIEW public.only_view AS SELECT 1 value',
      'CREATE SEQUENCE public.only_sequence',
      'CREATE FUNCTION public.only_function() RETURNS integer LANGUAGE SQL AS $$ SELECT 1 $$',
      "CREATE TYPE public.only_type AS ENUM ('synthetic')",
    ]) {
      await candidate.query('BEGIN');
      try {
        await candidate.query(ddl);
        await assert.rejects(() => installSchema(candidate, ''), /restricted to a newly created empty disposable database/);
      } finally { await candidate.query('ROLLBACK'); }
    }
    // All objects rolled back; an empty schema proceeds to input validation, not DDL.
    await assert.rejects(() => installSchema(candidate, ''), /Full canonical export missing/);
  } finally {
    await candidate.end();
    await admin.query(`DROP DATABASE ${database}`);
  }
});

for (const includeAmendments of [false, true]) {
  test(`real PostgreSQL: late installer failure rolls back all migrations and permits clean retry, amendments=${includeAmendments}`, async () => {
    const database = `ledgerly_migration_rollback_${includeAmendments ? 'amended' : 'original'}_test`;
    await admin.query(`CREATE DATABASE ${database}`);
    const candidate = new pg.Client({ host: socket, port: 55441, user: 'w03_bootstrap',
      database, password: '', ssl: false, options: '-c timezone=UTC' });
    try {
      await candidate.connect();
      const { installSchema, exportSchema } = await import(
        pathToFileURL(path.join(process.cwd(), 'tools/accounting-flow/schema.mjs')).href);
      const sql = exportSchema();
      const objects = async () => (await candidate.query(`SELECT count(*)::int n FROM (
        SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace
        UNION ALL SELECT oid FROM pg_proc WHERE pronamespace='public'::regnamespace
        UNION ALL SELECT oid FROM pg_type WHERE typnamespace='public'::regnamespace
      ) objects`)).rows[0].n;
      assert.equal(await objects(), 0);
      let injected = false;
      // Fail with a real PostgreSQL error after the table migrations and before
      // canonical security installation. No installer bypass or ambient DB is used.
      const failingAdmin = { query: async (statement, values) => {
        if (!injected && statement.startsWith('ALTER TABLE public.accounting_posting_effects OWNER')) {
          injected = true;
          const { rows: [installed] } = await candidate.query(`SELECT
            to_regclass('public.accounting_document_sources') sources,
            to_regclass('public.accounting_paid_credit_operations') paid_credits,
            to_regclass('public.w03_invoice_drafts') drafts`);
          assert.ok(installed.sources); assert.ok(installed.paid_credits); assert.ok(installed.drafts);
          return candidate.query('SELECT 1 / 0');
        }
        return candidate.query(statement, values);
      } };
      await assert.rejects(() => installSchema(failingAdmin, sql, { includeAmendments }),
        error => error.code === '22012');
      assert.equal(injected, true, 'failure must occur after the real migrations ran');
      assert.equal(await objects(), 0, 'ROLLBACK must remove all partial schema objects');
      await installSchema(candidate, sql, { includeAmendments });
      assert.ok(await objects() > 0);
      const { rows: [installed] } = await candidate.query(`SELECT
        to_regclass('public.accounting_document_sources') sources,
        to_regclass('public.accounting_document_amendments') amendments,
        to_regclass('public.accounting_document_amendment_heads') heads`);
      assert.ok(installed.sources);
      assert.equal(Boolean(installed.amendments), includeAmendments);
      assert.equal(Boolean(installed.heads), includeAmendments);
      const before = await fingerprintDatabase(candidate);
      await assert.rejects(() => installSchema(candidate, sql, { includeAmendments }),
        /restricted to a newly created empty disposable database/);
      assertSameFingerprint(before, await fingerprintDatabase(candidate));
    } finally {
      await candidate.end();
      await admin.query(`DROP DATABASE ${database}`);
    }
  });
}

for (const includeAmendments of [false, true]) {
  for (const winnerCommits of [false, true]) {
    test(`real PostgreSQL: installer serializes and rechecks after competing migration, amendments=${includeAmendments}, commit=${winnerCommits}`, async () => {
      const database = `ledgerly_migration_race_${includeAmendments ? 'amended' : 'original'}_${winnerCommits ? 'commit' : 'rollback'}_test`;
      await admin.query(`CREATE DATABASE ${database}`);
      const connection = () => new pg.Client({ host: socket, port: 55441, user: 'w03_bootstrap',
        database, password: '', ssl: false, options: '-c timezone=UTC' });
      const winner = connection(), contender = connection();
      let installation;
      try {
        await winner.connect(); await contender.connect();
        const { installSchema, exportSchema } = await import(
          pathToFileURL(path.join(process.cwd(), 'tools/accounting-flow/schema.mjs')).href);
        const sql = exportSchema();
        await winner.query('BEGIN');
        await winner.query('SELECT pg_advisory_xact_lock(17428, 3003)');
        let announceLock;
        const requestedLock = new Promise(resolve => { announceLock = resolve; });
        const contenderAdmin = { query: (statement, values) => {
          const result = contender.query(statement, values);
          if (statement === 'SELECT pg_advisory_xact_lock(17428, 3003)') announceLock();
          return result;
        } };
        // Attach rejection handling immediately; the losing installation must be
        // a clean empty-schema refusal, never a partial migration or DDL error.
        installation = installSchema(contenderAdmin, sql, { includeAmendments })
          .then(() => ({ ok: true }), error => ({ ok: false, error }));
        await Promise.race([requestedLock, installation.then(result => {
          throw result.error ?? Error("Installer completed without requesting the migration lock");
        })]);
        const pid = contender.processID;
        const deadline = Date.now() + 5000;
        let waiting = false;
        do {
          waiting = (await winner.query(`SELECT EXISTS(SELECT 1 FROM pg_locks
            WHERE pid=$1 AND locktype='advisory' AND NOT granted) waiting`, [pid])).rows[0].waiting;
          if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
        } while (!waiting && Date.now() < deadline);
        assert.equal(waiting, true, 'contender must wait on the transaction migration lock');
        await winner.query('CREATE TABLE public.competing_migration_evidence(value text NOT NULL)');
        await winner.query("INSERT INTO public.competing_migration_evidence VALUES ('retained synthetic evidence')");
        await winner.query(winnerCommits ? 'COMMIT' : 'ROLLBACK');
        const result = await installation;
        if (winnerCommits) {
          assert.equal(result.ok, false);
          assert.match(result.error.message, /restricted to a newly created empty disposable database/);
          assert.deepEqual((await contender.query('SELECT * FROM public.competing_migration_evidence')).rows,
            [{ value: 'retained synthetic evidence' }]);
          assert.equal((await contender.query("SELECT to_regclass('public.accounting_document_sources') sources")).rows[0].sources, null);
        } else {
          assert.equal(result.ok, true, result.error?.message);
          const { rows: [installed] } = await contender.query(`SELECT
            to_regclass('public.accounting_document_sources') sources,
            to_regclass('public.accounting_document_amendments') amendments,
            to_regclass('public.competing_migration_evidence') competing`);
          assert.ok(installed.sources);
          assert.equal(Boolean(installed.amendments), includeAmendments);
          assert.equal(installed.competing, null);
        }
        // Success and refusal both release the transaction lock; no stale lease.
        const acquired = (await winner.query('SELECT pg_try_advisory_lock(17428, 3003) acquired')).rows[0].acquired;
        assert.equal(acquired, true);
        await winner.query('SELECT pg_advisory_unlock(17428, 3003)');
      } finally {
        await winner.query('ROLLBACK').catch(() => {});
        if (installation) await installation;
        await contender.end(); await winner.end();
        await admin.query(`DROP DATABASE ${database}`);
      }
    });
  }
}

async function historyAPI() {
  const api = await import(pathToFileURL(path.join(process.cwd(), 'tools/development/migrations/registry.mjs')).href);
  return { ...api, inputs: api.loadMigrationInputs(process.cwd()) };
}
const accountingFlowProfile = { includeAmendments: true, includePayrollEmployees: true };
test('real PostgreSQL: applied migration history is readable but never mutable by runtime', async () => {
  const { checkInstalledMigrationHistory, inputs } = await historyAPI();
  await unchangedAfterRollback(async () => {
    await restricted();
    assert.equal(await checkInstalledMigrationHistory(admin, inputs, accountingFlowProfile), true);
  });
  for (const sql of [
    "INSERT INTO schema_migrations(id,sha256,contract_version,dependencies) VALUES('unexpected',repeat('0',64),1,'[]')",
    "UPDATE schema_migrations SET contract_version=2", 'DELETE FROM schema_migrations', 'TRUNCATE schema_migrations',
  ]) await unchangedAfterRollback(async () => {
    await restricted(); await assert.rejects(() => admin.query(sql), error => error.code === '42501');
  });
});
for (const [name, sql] of [
  ['checksum', "UPDATE schema_migrations SET sha256=repeat('0',64) WHERE id='accounting-documents'"],
  ['newer version', "UPDATE schema_migrations SET contract_version=2 WHERE id='accounting-documents'"],
  ['dependency', "UPDATE schema_migrations SET dependencies='[\"unknown\"]' WHERE id='accounting-documents'"],
  ['missing entry', "DELETE FROM schema_migrations WHERE id='accounting-documents'"],
  ['unknown entry', "INSERT INTO schema_migrations(id,sha256,contract_version,dependencies) VALUES('unknown',repeat('0',64),1,'[]')"],
]) test(`real PostgreSQL: ${name} history corruption fails compatibility without automatic repair`, async () => {
  const { checkInstalledMigrationHistory, inputs } = await historyAPI();
  await unchangedAfterRollback(async () => {
    await admin.query('ALTER TABLE schema_migrations DISABLE TRIGGER ledgerly_migration_history_immutable');
    await admin.query(sql);
    await restricted();
    await assert.rejects(() => checkInstalledMigrationHistory(admin, inputs, accountingFlowProfile),
      { code: 'MIGRATION_HISTORY_INCOMPATIBLE' });
  });
});
test('real PostgreSQL: absent migration history fails closed with no automatic creation', async () => {
  const { checkInstalledMigrationHistory, inputs } = await historyAPI();
  await unchangedAfterRollback(async () => {
    await admin.query('ALTER TABLE schema_migrations RENAME TO held_migration_history');
    await restricted();
    await assert.rejects(() => checkInstalledMigrationHistory(admin, inputs, accountingFlowProfile),
      { code: 'MIGRATION_HISTORY_UNAVAILABLE' });
  });
});
test('real PostgreSQL: interrupted migration-history recording leaves no DDL or version rows', async () => {
  const { recordInstalledMigrationHistory, expectedMigrationHistory, inputs } = await historyAPI();
  const profile = { includeAmendments: true, includePayRevisions: true, includePayrollEmployees: true };
  const database = 'ledgerly_history_failure_test';
  await admin.query(`CREATE DATABASE ${database}`);
  const candidate = new pg.Client({ host: socket, port: 55441, user: 'w03_bootstrap',
    database, password: '', ssl: false, options: '-c timezone=UTC' });
  try {
    await candidate.connect();
    await candidate.query('BEGIN');
    let inserts = 0;
    const interrupted = { query: async (sql, params) => {
      if (sql.startsWith('INSERT INTO public.schema_migrations') && ++inserts === 2)
        throw Object.assign(new Error('Synthetic interruption'), { code: 'SYNTHETIC_INTERRUPTION' });
      return candidate.query(sql, params);
    } };
    await assert.rejects(() => recordInstalledMigrationHistory(interrupted, inputs, profile),
      { code: 'SYNTHETIC_INTERRUPTION' });
    await candidate.query('ROLLBACK');
    assert.equal((await candidate.query("SELECT to_regclass('public.schema_migrations') present")).rows[0].present, null);
    assert.equal((await candidate.query("SELECT count(*)::int n FROM pg_proc WHERE pronamespace='public'::regnamespace")).rows[0].n, 0);
    await candidate.query('BEGIN');
    await recordInstalledMigrationHistory(candidate, inputs, profile);
    await candidate.query('COMMIT');
    const { rows } = await candidate.query('SELECT id,sha256,contract_version,dependencies FROM schema_migrations ORDER BY id');
    const expected = expectedMigrationHistory(inputs, profile);
    const byId = entries => new Map(entries.map(row => [row.id, row]));
    assert.deepEqual(byId(rows), byId(expected));
    assert.deepEqual(rows.map(row => row.id).sort(), Object.keys(inputs).sort());
  } finally { await candidate.end(); await admin.query(`DROP DATABASE ${database}`); }
});

test('populated backup rehearses the amendment upgrade, rollback, retry and restored readback', async () => {
  const sourceDb = 'ledgerly_upgrade_source_test', targetDb = 'ledgerly_upgrade_copy_test';
  const restoredDb = 'ledgerly_upgrade_restored_test';
  const { execFileSync,spawnSync,spawn } = await import('node:child_process');
  const { installSchema, exportSchema } = await import(
    pathToFileURL(path.join(process.cwd(),'tools/accounting-flow/schema.mjs')).href);
  const { inputs, checkInstalledMigrationHistory, expectedMigrationHistory, appendLegacyDependencyCorrection } = await historyAPI();
  const databases = [], clients = [];
  const connect = async name => {
    // Names originate only from this rehearsal. CREATE must succeed before cleanup owns the database.
    await admin.query('CREATE DATABASE '+name);
    databases.push(name);
    const client = new pg.Client({host:socket,port:55441,user:'w03_bootstrap',database:name,ssl:false});
    clients.push(client);
    await client.connect();
    return client;
  };
  const args = name => ['-h',socket,'-p','55441','-U','w03_bootstrap','-d',name];
  const dump = name => execFileSync('pg_dump',[...args(name),'--format=custom'],{maxBuffer:64*1024*1024});
  const restore = (name,archive) => execFileSync('pg_restore',[...args(name),'--exit-on-error','--single-transaction'],{input:archive});
  try {
    const source = await connect(sourceDb);
    await installSchema(source,exportSchema());
    await source.query("INSERT INTO companies(id,name) VALUES ('00000000-0000-4000-8000-000000000001','Synthetic upgrade business')");
    await source.query(`INSERT INTO public.employee_pay_records(company_id,employee_id,id,effective_from,annual_salary_pence)
      VALUES ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000003','2026-04-06',4200000)`);
    execFileSync('pnpm',['--filter','@workspace/api-server','exec','esbuild',
      '../../tools/development/migrations/seed-upgrade-invoice.mjs','--bundle','--platform=node','--format=cjs',
      '--external:pg','--outfile=../../generated-artifacts/seed-upgrade-invoice.cjs'],{stdio:'inherit'});
    execFileSync(process.execPath,['generated-artifacts/seed-upgrade-invoice.cjs'],{stdio:'inherit',timeout:30000,
      env:{...process.env,
        DATABASE_URL:'postgresql://ledgerly_api@localhost/'+sourceDb+'?host='+encodeURIComponent(socket)+'&port=55441'}});
    const invoiceEvidence = async client => (await client.query(`SELECT d.company_id,d.id,d.revision,d.number,d.journal_id,
      d.money->>'gross_pence' AS gross,e.id AS evidence_id,e.terms_hash,e.evidence_hash,
      e.terms->>'discount_gross_pence' AS discount,b.binding_hash,
      (SELECT sum(l.debit_minor)::text FROM public.canonical_journal_lines l
       WHERE l.company_id=d.company_id AND l.journal_entry_id=j.id) AS debits,
      (SELECT sum(l.credit_minor)::text FROM public.canonical_journal_lines l
       WHERE l.company_id=d.company_id AND l.journal_entry_id=j.id) AS credits
      FROM public.accounting_document_sources d
      JOIN public.canonical_journal_entries j ON j.company_id=d.company_id AND j.id=d.journal_id
      JOIN public.conditional_discount_original_bindings b ON b.company_id=d.company_id AND b.document_id=d.id AND b.journal_id=j.id
      JOIN public.conditional_discount_evidence e ON e.company_id=d.company_id AND e.party_id=d.party_id
        AND e.id::text=d.source#>>'{conditional_discount,evidence_receipt_id}'
      WHERE d.kind='sales_invoice' AND d.status='posted'`)).rows;
    const posted = await invoiceEvidence(source);
    assert.equal(posted.length,1);
    assert.deepEqual([posted[0].gross,posted[0].discount,posted[0].debits,posted[0].credits],['12000','1200','12000','12000']);
    const before = await fingerprintDatabase(source);
    const candidate = await connect(targetDb);
    restore(targetDb,dump(sourceDb));
    assertSameFingerprint(before,await fingerprintDatabase(candidate));
    const manifest = 'artifacts/api-server/.replit-artifact/artifact.toml';
    const command = JSON.parse(execFileSync('python3',['-c',
      'import json, sys, tomllib; print(json.dumps(tomllib.load(open(sys.argv[1],"rb"))["services"][0]["production"]["run"]))',
      manifest],{encoding:'utf8'}));
    const [executable,...releaseArgs] = command.args;
    assert.equal(executable,'node');
    const probeArgs = ['artifacts/api-server/dist/index.mjs','--check-amendment-schema'];
    const releaseEnv = (database,port) => ({...command.env,PATH:process.env.PATH,PORT:String(port),
      DATABASE_URL:'postgresql://ledgerly_api@localhost/'+database+'?host='+encodeURIComponent(socket)+'&port=55441'});
    const probe = (database,args) => {
      const {status,stdout,stderr} = spawnSync(process.execPath,args,{
        cwd:process.cwd(),encoding:'utf8',timeout:15000,env:releaseEnv(database,0)});
      return {status,log:stdout+stderr};
    };
    const standardArgs = ['--enable-source-maps','artifacts/api-server/dist/index.mjs'];
    assert.equal(command.env.NODE_ENV,'production');
    for (const args of [probeArgs,releaseArgs,standardArgs]) {
      const refused = probe(targetDb,args);
      assert.equal(refused.status,1,refused.log);
      assert.match(refused.log,/MIGRATION_HISTORY_INCOMPATIBLE/);
      assert.doesNotMatch(refused.log,/Server listening/);
    }
    const oldHistory = (await candidate.query('SELECT * FROM public.schema_migrations ORDER BY id')).rows;
    const oldIds = new Set(oldHistory.map(row=>row.id));
    const additions = expectedMigrationHistory(inputs,{includeAmendments:true}).filter(row=>!oldIds.has(row.id));
    assert.deepEqual(additions.map(row=>row.id),['accounting-document-amendments',
      'conditional-discount-corrected-observations','conditional-discount-commercial-credits']);
    const {rehearseAmendmentUpgrade,rehearsePayRevisionUpgrade} = await import(pathToFileURL(
      path.join(process.cwd(),'tools/development/migrations/rehearse-amendments.mjs')).href);
    const apply = client => rehearseAmendmentUpgrade(client,socket,process.cwd());
    await assert.rejects(()=>apply(source),/Disposable upgrade copy required/);
    for (const row of additions) {
      const interrupted = {query:async (sql,values) => {
        const result = await candidate.query(sql,values);
        if (sql.startsWith('INSERT INTO public.schema_migrations') && values[0] === row.id)
          throw Error('Injected rehearsal interruption');
        return result;
      }};
      await assert.rejects(()=>apply(interrupted),/Injected rehearsal interruption/);
      assertSameFingerprint(before,await fingerprintDatabase(candidate));
    }
    await candidate.query('CREATE TABLE accounting_document_amendment_heads (id integer)');
    try { await assert.rejects(()=>apply(candidate),/Unexpected partial amendment schema/); }
    finally { await candidate.query('DROP TABLE accounting_document_amendment_heads'); }
    assertSameFingerprint(before,await fingerprintDatabase(candidate));
    assert.deepEqual(await apply(candidate),additions.map(row=>row.id));
    assert.equal(await amendmentSchema(candidate),true);
    assert.deepEqual(await invoiceEvidence(candidate),posted);
    const after = await fingerprintDatabase(candidate);
    // A restored upgraded schema must grant the same rights and enforce the same
    // constraints and triggers as the reviewed fresh installation of this version.
    const fresh = await connect('ledgerly_upgrade_fresh_reference_test');
    await installSchema(fresh,exportSchema(),{includeAmendments:true});
    const reference = await fingerprintDatabase(fresh);
    assert.deepEqual(after.controlDigests,reference.controlDigests);
    assert.deepEqual(after.tables.map(table=>table.table),reference.tables.map(table=>table.table));

    for (const table of before.tables.filter(table=>table.table !== 'schema_migrations')) {
      assert.deepEqual(after.tables.find(current=>current.table === table.table),table);
    }
    const preserved = (await candidate.query('SELECT * FROM public.schema_migrations WHERE id=ANY($1) ORDER BY id',[[...oldIds]])).rows;
    assert.deepEqual(preserved,oldHistory);
    await assert.rejects(()=>apply(candidate),{code:'MIGRATION_HISTORY_INCOMPATIBLE'});
    assertSameFingerprint(after,await fingerprintDatabase(candidate));
    const recovered = await connect(restoredDb);
    restore(restoredDb,dump(targetDb));
    assertSameFingerprint(after,await fingerprintDatabase(recovered));
    assert.deepEqual(await invoiceEvidence(recovered),posted);
    // Recreate the committed legacy installer output on the isolated restored copy.
    // Re-enable the immutable trigger before committing the fixture or invoking repair.
    await recovered.query('BEGIN');
    try {
      await recovered.query('ALTER TABLE public.schema_migrations DISABLE TRIGGER ledgerly_migration_history_immutable');
      for (const [id,previous] of [
        ['conditional-discount-replacements','conditional-discount-compensations'],
        ['conditional-discount-cash-reversal','conditional-discount-replacements'],
        ['conditional-discount-replacement-observations','conditional-discount-cash-reversal'],
      ]) await recovered.query('UPDATE public.schema_migrations SET dependencies=jsonb_build_array($2::text) WHERE id=$1',[id,previous]);
      await recovered.query('ALTER TABLE public.schema_migrations ENABLE ALWAYS TRIGGER ledgerly_migration_history_immutable');
      await recovered.query('COMMIT');
    } catch (error) { await recovered.query('ROLLBACK'); throw error; }
    const blocked = probe(restoredDb,releaseArgs);
    assert.equal(blocked.status,1,blocked.log);
    assert.match(blocked.log,/MIGRATION_HISTORY_LEGACY_DEPENDENCIES/);
    const history = async client => (await client.query('SELECT * FROM public.schema_migrations ORDER BY id')).rows;
    const committed = await history(recovered);
    const profile = {includeAmendments:true};
    assert.equal(await appendLegacyDependencyCorrection(recovered,inputs,profile),true);
    assert.equal(await appendLegacyDependencyCorrection(recovered,inputs,profile),false);
    const forwardHistory = await history(recovered);
    assert.equal(forwardHistory.length,committed.length+1);
    assert.deepEqual(forwardHistory.filter(row=>row.id!=='migration-history-dependencies-v1'),committed);
    const {validateInstalledMigrationHistory} = await historyAPI();
    const expectedHistory=expectedMigrationHistory(inputs,profile);
    for (const change of [{sha256:'0'.repeat(64)},{contract_version:2},{dependencies:[]}]) {
      const tampered = forwardHistory.map(row=>row.id==='migration-history-dependencies-v1' ? {...row,...change} : row);
      assert.throws(()=>validateInstalledMigrationHistory(tampered,expectedHistory),{code:'MIGRATION_HISTORY_INCOMPATIBLE'});
    }
    const repaired = await fingerprintDatabase(recovered);
    assert.deepEqual(repaired.controlDigests,after.controlDigests);
    assert.deepEqual(repaired.tables.filter(t=>t.table!=='schema_migrations'),after.tables.filter(t=>t.table!=='schema_migrations'));
    assert.deepEqual(await invoiceEvidence(recovered),posted);
    const restoredRepairDb='ledgerly_forward_fix_restored_test';
    const restoredRepair=await connect(restoredRepairDb);
    restore(restoredRepairDb,dump(restoredDb));
    assertSameFingerprint(repaired,await fingerprintDatabase(restoredRepair));
    const restoredProbe=probe(restoredRepairDb,probeArgs);
    assert.equal(restoredProbe.status,0,restoredProbe.log);
    await restoredRepair.query('ALTER FUNCTION public.conditional_remaining_money(jsonb,jsonb) RENAME TO temporarily_missing_remaining_money');
    try {
      for (const args of [standardArgs,releaseArgs]) {
        const missing = probe(restoredRepairDb,args);
        assert.equal(missing.status,1,missing.log);
        assert.match(missing.log,/CORRECTION_SCHEMA_INCOMPLETE/);
        assert.doesNotMatch(missing.log,/Server listening/);
      }
    } finally {
      await restoredRepair.query('ALTER FUNCTION public.temporarily_missing_remaining_money(jsonb,jsonb) RENAME TO conditional_remaining_money');
    }
    const ready = probe(restoredDb,probeArgs);
    assert.equal(ready.status,0,ready.log);
    assert.match(ready.log,/Amendment schema release check passed/);
    // The positive control must actually listen; a check-only command also exits 0.
    const {createServer,connect:createConnection} = await import('node:net');
    const {once} = await import('node:events');
    const temporary = createServer();
    temporary.listen(0,'127.0.0.1');
    await once(temporary,'listening');
    const port = temporary.address().port;
    await new Promise(resolve=>temporary.close(resolve));
    const verifyStartup = async (database,args,expectedCapability) => {
      const service = spawn(process.execPath,args,{env:releaseEnv(database,port),stdio:['ignore','pipe','pipe']});
      const stopped = once(service,'exit');
      let output = '';
      service.stdout.on('data',chunk=>{output += chunk;});
      service.stderr.on('data',chunk=>{output += chunk;});
      try {
        const deadline = Date.now()+15000;
        while (!output.includes('Server listening') && service.exitCode === null && Date.now()<deadline)
          await new Promise(resolve=>setTimeout(resolve,25));
        assert.ok(output.includes('Server listening'),output);
        const connection = createConnection({host:'127.0.0.1',port});
        try { await once(connection,'connect'); } finally { connection.destroy(); }
        const response = await fetch('http://127.0.0.1:'+port+'/api/capabilities/pay-revision-review');
        assert.equal(response.status,200);
        assert.equal(response.headers.get('cache-control'),'no-store');
        assert.deepEqual(await response.json(),{enabled:expectedCapability});
      } finally { service.kill(); await stopped; }
    };
    for (const args of [releaseArgs,standardArgs]) await verifyStartup(restoredDb,args,false);
    await recovered.query('ALTER TABLE public.accounting_document_amendments DISABLE TRIGGER accounting_amendment_immutable');
    try {
      const broken = probe(restoredDb,releaseArgs);
      assert.equal(broken.status,1,broken.log);
      assert.match(broken.log,/CORRECTION_SCHEMA_INCOMPLETE/);
    } finally {
      await recovered.query('ALTER TABLE public.accounting_document_amendments ENABLE ALWAYS TRIGGER accounting_amendment_immutable');
    }
    assertSameFingerprint(repaired,await fingerprintDatabase(recovered));
    assert.equal(await checkInstalledMigrationHistory(recovered,inputs,{includeAmendments:true}),true);
    await recovered.query('SET ROLE ledgerly_api');
    try { assert.equal(await amendmentSchema(recovered),true); }
    finally { await recovered.query('RESET ROLE'); }
    assertSameFingerprint(before,await fingerprintDatabase(source));
    // The payroll upgrade starts from a populated copy with previously repaired history.
    const payrollDb = 'ledgerly_pay_revision_upgrade_copy_test';
    const payroll = await connect(payrollDb);
    restore(payrollDb,dump(restoredDb));
    const upgrade = client => rehearsePayRevisionUpgrade(client,socket,process.cwd());
    await assert.rejects(() => upgrade(recovered),/Disposable upgrade copy required/);
    await assert.rejects(() => upgrade({query:async (sql,params) => {
      const result = await payroll.query(sql,params);
      if (sql.startsWith('INSERT INTO public.schema_migrations')) throw Error('Interrupted payroll migration');
      return result;
    }}),/Interrupted payroll migration/);
    assertSameFingerprint(repaired,await fingerprintDatabase(payroll));
    await upgrade(payroll);
    const upgraded = await fingerprintDatabase(payroll);
    const payrollFresh = await connect('ledgerly_pay_revision_fresh_reference_test');
    await installSchema(payrollFresh,exportSchema(),{includeAmendments:true,includePayRevisions:true});
    const freshPayroll = await fingerprintDatabase(payrollFresh);
    assert.deepEqual(upgraded.controlDigests,freshPayroll.controlDigests);
    assert.deepEqual(upgraded.tables.map(row=>row.table),freshPayroll.tables.map(row=>row.table));
    assert.deepEqual(upgraded.tables.filter(row=>!['schema_migrations','pay_run_draft_revisions'].includes(row.table)),
      repaired.tables.filter(row=>row.table!=='schema_migrations'));
    const upgradedHistory = await history(payroll);
    assert.deepEqual(upgradedHistory.filter(row=>row.id!=='pay-run-draft-revisions'),forwardHistory);
    await assert.rejects(() => upgrade(payroll),{code:'MIGRATION_HISTORY_INCOMPATIBLE'});
    assertSameFingerprint(upgraded,await fingerprintDatabase(payroll));
    const payrollRestoredDb = 'ledgerly_pay_revision_upgrade_restored_test';
    const payrollRestored = await connect(payrollRestoredDb);
    restore(payrollRestoredDb,dump(payrollDb));
    assertSameFingerprint(upgraded,await fingerprintDatabase(payrollRestored));
    assert.deepEqual(await invoiceEvidence(payrollRestored),posted);
    assertSameFingerprint(repaired,await fingerprintDatabase(recovered));
    const payProbe = [...probeArgs,'--require-pay-revision-schema'];
    const compatible = probe(payrollRestoredDb,payProbe);
    assert.equal(compatible.status,0,compatible.log);
    await verifyStartup(payrollRestoredDb,[...standardArgs,'--require-pay-revision-schema'],true);
    const oldProfile = probe(restoredDb,payProbe);
    assert.equal(oldProfile.status,1,oldProfile.log);
    assert.match(oldProfile.log,/MIGRATION_HISTORY_INCOMPATIBLE/);
    for (const [damage,repair] of [
      ['ALTER TABLE public.pay_run_draft_revisions RENAME COLUMN payday TO former_payday',
       'ALTER TABLE public.pay_run_draft_revisions RENAME COLUMN former_payday TO payday'],
      ['ALTER TABLE public.pay_run_draft_revisions DISABLE TRIGGER pay_run_draft_source_check',
       'ALTER TABLE public.pay_run_draft_revisions ENABLE TRIGGER pay_run_draft_source_check'],
      ['GRANT UPDATE(employee_lines) ON public.pay_run_draft_revisions TO ledgerly_api',
       'REVOKE UPDATE(employee_lines) ON public.pay_run_draft_revisions FROM ledgerly_api'],
    ]) {
      await payrollRestored.query(damage);
      try {
        const refused = probe(payrollRestoredDb,[...standardArgs,'--require-pay-revision-schema']);
        assert.equal(refused.status,1,refused.log);
        assert.match(refused.log,/PAY_REVISION_SCHEMA_INCOMPLETE/);
        assert.doesNotMatch(refused.log,/Server listening/);
      } finally { await payrollRestored.query(repair); }
    }
    assertSameFingerprint(upgraded,await fingerprintDatabase(payrollRestored));
    console.log('PAY_REVISION_UPGRADE_REHEARSAL',JSON.stringify({rollbackVerified:true,existingTablesPreserved:true,
      freshControlsMatch:true,restored:true,originalHistoryPreserved:true,sourceUnchanged:true}));
    console.log('POPULATED_UPGRADE_REHEARSAL',JSON.stringify({originalHistory:oldIds.size,added:additions.map(row=>row.id),
      verifiedPriorTables:before.tables.length-1,rollbackBoundaries:additions.length,restored:true,freshControlsMatch:true,manifestStartupVerified:true,postedInvoiceVerified:true,legacyForwardFixVerified:true,sourceUnchanged:true}));
  } finally {
    for (const client of clients.reverse()) await client.end();
    for (const name of databases.reverse()) await admin.query('DROP DATABASE '+name);
  }
});
