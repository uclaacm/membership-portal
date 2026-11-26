// Keep the schedule in one place for RSVP creation, event edits, and the worker.
function reminderScheduleSql(startDate) {
  return `
    (VALUES
      ('one_day', ${startDate} - INTERVAL '1 day')
    )`;
}

async function scheduleRsvpReminders(db, rsvpId, transaction) {
  await db.query(`
    INSERT INTO "event_reminders"
      ("rsvpId", "kind", "dueAt", "status", "attempts", "createdAt", "updatedAt")
    SELECT r."id", schedule.kind, schedule."dueAt", 'pending', 0, NOW(), NOW()
    FROM "rsvps" AS r
    JOIN "events" AS e ON e."uuid" = r."event"
    JOIN "users" AS u ON u."uuid" = r."user"
    CROSS JOIN LATERAL ${reminderScheduleSql('e."startDate"')} AS schedule(kind, "dueAt")
    WHERE r."id" = :rsvpId
      AND r."emailRemindersEnabled" = TRUE
      AND u."eventReminderEmailsEnabled" = TRUE
      AND schedule."dueAt" > NOW()
      AND schedule."dueAt" < e."startDate"
    ON CONFLICT ("rsvpId", "kind") DO NOTHING;
  `, { replacements: { rsvpId }, transaction });
}

// Sent reminders stay sent after a reschedule. Unsent times are rebuilt.
async function reconcileEventReminders(db, eventUuid, transaction) {
  await db.query(`
    DELETE FROM "event_reminders" AS reminder
    USING "rsvps" AS rsvp
    WHERE reminder."rsvpId" = rsvp."id"
      AND rsvp."event" = :eventUuid
      AND reminder."status" = 'pending';
  `, { replacements: { eventUuid }, transaction });

  await db.query(`
    INSERT INTO "event_reminders"
      ("rsvpId", "kind", "dueAt", "status", "attempts", "createdAt", "updatedAt")
    SELECT r."id", schedule.kind, schedule."dueAt", 'pending', 0, NOW(), NOW()
    FROM "rsvps" AS r
    JOIN "events" AS e ON e."uuid" = r."event"
    JOIN "users" AS u ON u."uuid" = r."user"
    CROSS JOIN LATERAL ${reminderScheduleSql('e."startDate"')} AS schedule(kind, "dueAt")
    WHERE r."event" = :eventUuid
      AND r."emailRemindersEnabled" = TRUE
      AND u."eventReminderEmailsEnabled" = TRUE
      AND schedule."dueAt" > NOW()
      AND schedule."dueAt" < e."startDate"
    ON CONFLICT ("rsvpId", "kind") DO NOTHING;
  `, { replacements: { eventUuid }, transaction });
}

// Event deletion does not delete RSVPs, so explicitly remove unsent reminders.
async function clearUnsentEventReminders(db, eventUuid, transaction) {
  await db.query(`
    DELETE FROM "event_reminders" AS reminder
    USING "rsvps" AS rsvp
    WHERE reminder."rsvpId" = rsvp."id"
      AND rsvp."event" = :eventUuid
      AND reminder."status" <> 'sent';
  `, { replacements: { eventUuid }, transaction });
}

module.exports = {
  reminderScheduleSql, scheduleRsvpReminders, reconcileEventReminders, clearUnsentEventReminders,
};
