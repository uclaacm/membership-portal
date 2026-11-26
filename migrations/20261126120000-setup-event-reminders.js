/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    // db-init creates these fields on fresh installs. The same statements also
    // upgrade databases that ran earlier versions of the reminder feature.
    await queryInterface.sequelize.query(`
      ALTER TABLE "rsvps"
        ADD COLUMN IF NOT EXISTS "emailRemindersEnabled" BOOLEAN NOT NULL DEFAULT FALSE;

      ALTER TABLE "users"
        ADD COLUMN IF NOT EXISTS "eventReminderEmailsEnabled" BOOLEAN NOT NULL DEFAULT TRUE;

      CREATE TABLE IF NOT EXISTS "event_reminders" (
        "id" SERIAL PRIMARY KEY,
        "rsvpId" INTEGER NOT NULL REFERENCES "rsvps" ("id") ON DELETE CASCADE,
        "kind" VARCHAR(16) NOT NULL,
        "dueAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "status" VARCHAR(16) NOT NULL DEFAULT 'pending',
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "sentAt" TIMESTAMP WITH TIME ZONE,
        "lastError" TEXT,
        "claimedAt" TIMESTAMP WITH TIME ZONE,
        "nextAttemptAt" TIMESTAMP WITH TIME ZONE,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      );

      ALTER TABLE "event_reminders"
        ADD COLUMN IF NOT EXISTS "kind" VARCHAR(16) NOT NULL DEFAULT 'legacy',
        ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP WITH TIME ZONE;
      ALTER TABLE "event_reminders" ALTER COLUMN "kind" DROP DEFAULT;

      DROP INDEX IF EXISTS "event_reminders_rsvp_unique";
      CREATE UNIQUE INDEX IF NOT EXISTS "event_reminders_rsvp_kind_unique"
        ON "event_reminders" ("rsvpId", "kind");
      CREATE INDEX IF NOT EXISTS "event_reminders_due_index"
        ON "event_reminders" ("status", "dueAt");
      CREATE INDEX IF NOT EXISTS "event_reminders_claim_index"
        ON "event_reminders" ("status", "claimedAt");

      DELETE FROM "event_reminders"
      WHERE "kind" <> 'one_day' AND "status" <> 'sent';

      INSERT INTO "event_reminders"
        ("rsvpId", "kind", "dueAt", "status", "attempts", "createdAt", "updatedAt")
      SELECT r."id", 'one_day', e."startDate" - INTERVAL '1 day',
             'pending', 0, NOW(), NOW()
      FROM "rsvps" AS r
      JOIN "events" AS e ON e."uuid" = r."event"
      JOIN "users" AS u ON u."uuid" = r."user"
      WHERE r."emailRemindersEnabled" = TRUE
        AND u."eventReminderEmailsEnabled" = TRUE
        AND e."startDate" > NOW() + INTERVAL '1 day'
      ON CONFLICT ("rsvpId", "kind") DO NOTHING;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TABLE IF EXISTS "event_reminders";
      ALTER TABLE "rsvps" DROP COLUMN IF EXISTS "emailRemindersEnabled";
      ALTER TABLE "users" DROP COLUMN IF EXISTS "eventReminderEmailsEnabled";
    `);
  },
};
