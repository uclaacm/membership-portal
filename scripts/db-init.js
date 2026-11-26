/**
 * Runs db.sync() to create base tables before migrations execute.
 * This ensures base tables exist before migrations alter or backfill them.
 * On a fresh database, db.sync() creates the tables; on an existing database
 * it is a no-op.
 */
const { setup } = require('../app/db');

setup(false, false)
  .then(() => {
    console.log('DB tables initialized.');
    process.exit(0);
  })
  .catch((err) => {
    console.error('DB init failed:', err.message);
    process.exit(1);
  });
