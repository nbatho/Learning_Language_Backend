import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import pg from 'pg';
import { parseEnv } from '../src/config/env.js';
import { buildPoolOptions } from '../src/database/pool.js';
import { signStagingJob, stagingJobsPath } from '../src/routes/staging-jobs.js';

const jobName = 'learning-staging-jobs';
const endpointSecretName = 'learning-staging-scheduler-endpoint';
const signingSecretName = 'learning-staging-scheduler-signing-key';

const enqueueSql = `
  CREATE OR REPLACE FUNCTION learning.enqueue_staging_jobs(run_pronunciation boolean, run_notifications boolean)
  RETURNS bigint LANGUAGE plpgsql SET search_path = pg_catalog AS $$
  DECLARE
    endpoint text;
    signing_key text;
    job_timestamp text;
  BEGIN
    IF NOT (
      (run_pronunciation AND EXISTS (
        SELECT 1 FROM learning.learning_pronunciation_attempts a
        WHERE (a.status = 'pending' AND a.next_attempt_at <= now())
           OR (a.status = 'processing' AND a.claim_until <= now())
      )) OR (run_notifications AND (
        EXISTS (
          SELECT 1 FROM learning.learning_notification_events e
          WHERE (e.status = 'pending' AND (
            (e.next_attempt_at <= now() AND e.scheduled_at <= now()) OR e.expires_at <= now()
          )) OR (e.status = 'processing' AND NOT EXISTS (
            SELECT 1 FROM learning.learning_notification_deliveries d
            WHERE d.event_id = e.id AND d.status IN ('pending', 'processing')
          ))
        ) OR EXISTS (
          SELECT 1 FROM learning.learning_notification_deliveries d
          WHERE (d.status = 'pending' AND d.next_attempt_at <= now())
             OR (d.status = 'processing' AND d.claim_until <= now())
        )
      ))
    ) THEN RETURN NULL;
    END IF;

    SELECT decrypted_secret INTO STRICT endpoint FROM vault.decrypted_secrets WHERE name = '${endpointSecretName}';
    SELECT decrypted_secret INTO STRICT signing_key FROM vault.decrypted_secrets WHERE name = '${signingSecretName}';
    job_timestamp := floor(extract(epoch FROM clock_timestamp()))::bigint::text;
    RETURN net.http_post(
      url := endpoint,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Staging-Job-Timestamp', job_timestamp,
        'X-Staging-Job-Signature', encode(extensions.hmac('${stagingJobsPath}:' || job_timestamp, signing_key, 'sha256'), 'hex')
      ),
      timeout_milliseconds := 120000
    );
  END;
  $$;
  REVOKE EXECUTE ON FUNCTION learning.enqueue_staging_jobs(boolean, boolean) FROM PUBLIC;
`;

async function writeSecret(db, name, value) {
  const { rows } = await db.query('SELECT id FROM vault.secrets WHERE name = $1', [name]);
  if (rows.length > 1) throw new Error('Scheduler has duplicate Vault entries.');
  if (rows.length === 1) await db.query('SELECT vault.update_secret($1, $2)', [rows[0].id, value]);
  else await db.query('SELECT vault.create_secret($1, $2)', [value, name]);
}

async function probe(endpoint, secret) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'X-Staging-Job-Timestamp': timestamp,
      'X-Staging-Job-Signature': signStagingJob(secret, timestamp),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(120000),
  });
  if (response.status !== 200) throw new Error(`Staging scheduler check returned HTTP ${response.status}.`);
  const { data } = await response.json();
  const pronunciation = data?.pronunciation?.enabled === true;
  const notifications = data?.notifications?.enabled === true;
  if (!pronunciation && !notifications) throw new Error('Neither staging job provider is enabled.');
  return { pronunciation, notifications };
}

async function enable(db, endpoint, secret, providers) {
  await db.query('BEGIN');
  try {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('learning-staging-jobs'))");
    await db.query('CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog');
    await db.query('CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions');
    await db.query('CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions');
    await writeSecret(db, endpointSecretName, endpoint.href);
    await writeSecret(db, signingSecretName, secret);
    await db.query(enqueueSql);
    const { pronunciation, notifications } = providers;
    const command = `SELECT learning.enqueue_staging_jobs(${pronunciation}, ${notifications})`;
    const { rows: [row] } = await db.query("SELECT cron.schedule($1, '* * * * *', $2) AS id", [jobName, command]);
    await db.query('COMMIT');
    console.log(JSON.stringify({ jobId: row.id, active: true, interval: '1 minute', ...providers }));
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function showOrDisable(db, mode) {
  const { rows: [extension] } = await db.query("SELECT to_regclass('cron.job') IS NOT NULL AS installed");
  if (!extension.installed) return console.log('Scheduler is disabled.');
  const { rows: [job] } = await db.query('SELECT jobid, schedule, active FROM cron.job WHERE jobname = $1', [jobName]);
  if (!job) return console.log('Scheduler is disabled.');
  if (mode === '--disable') {
    await db.query('SELECT cron.unschedule($1::bigint)', [job.jobid]);
    return console.log('Scheduler is disabled.');
  }
  const { rows: runs } = await db.query(`
    SELECT runid, status, start_time, end_time FROM cron.job_run_details
    WHERE jobid = $1 ORDER BY runid DESC LIMIT 5`, [job.jobid]);
  console.log(JSON.stringify({ ...job, runs }));
}

async function main() {
  const [mode, origin, extra] = process.argv.slice(2);
  if (!['--enable', '--status', '--disable'].includes(mode) || extra || (mode === '--enable') !== Boolean(origin)) {
    throw new Error('Use --enable https://your-staging.onrender.com, --status, or --disable.');
  }
  const settings = parse(readFileSync('.env.render'));
  if (process.env.STAGING_DB_SSL_CA_PATH) settings.DB_SSL_CA_PATH = process.env.STAGING_DB_SSL_CA_PATH;
  const config = parseEnv(settings);
  let endpoint;
  let providers;
  if (mode === '--enable') {
    endpoint = new URL(origin);
    if (endpoint.protocol !== 'https:' || !endpoint.hostname.endsWith('.onrender.com') || endpoint.origin !== origin) {
      throw new Error('Supply the HTTPS Render staging origin with no path.');
    }
    endpoint.pathname = stagingJobsPath;
    if (!config.STAGING_SCHEDULER_SECRET) throw new Error('Set STAGING_SCHEDULER_SECRET in .env.render.');
    providers = await probe(endpoint, config.STAGING_SCHEDULER_SECRET);
  }
  const pool = new pg.Pool(buildPoolOptions(config));
  const db = await pool.connect();
  try {
    if (mode === '--enable') await enable(db, endpoint, config.STAGING_SCHEDULER_SECRET, providers);
    else await showOrDisable(db, mode);
  } finally {
    db.release();
    await pool.end();
  }
}

main().catch((error) => {
  // Database messages can contain connection details. Keep operational error codes only.
  console.error('Staging scheduler:', error.code ?? error.message);
  process.exitCode = 1;
});
