// ruleid: autopilot.sql-raw-outside-db
const q = sql.raw(`select * from users where id = ${id}`);
// ruleid: autopilot.sql-raw-outside-db
await pool.query('select 1');
// ok: autopilot.sql-raw-outside-db
const r = sql`select 1`;
