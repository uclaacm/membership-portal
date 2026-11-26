jest.mock('../../app/db', () => ({
  User: { findOne: jest.fn() },
  Activity: {},
  AuditLog: {},
  Event: { findOne: jest.fn() },
  RSVP: { userRSVPedEvent: jest.fn(), rsvpToEvent: jest.fn() },
  Secret: {},
  db: { transaction: jest.fn(), query: jest.fn() },
}));

jest.mock('../../app/audit', () => ({ recordAudit: jest.fn(), describeChanges: jest.fn() }));
jest.mock('../../app/committees', () => ({ findUnknownCommittees: jest.fn() }));
jest.mock('../../app/api/v1/membership/user/validation', () => ({
  validatePublicProfileLookup: [],
  validateDirectoryLookup: [],
  validateUserProfileUpdate: [],
  validateCareerProfileUpdate: [],
}));
jest.mock('../../app/event-reminders', () => ({ scheduleRsvpReminders: jest.fn() }));
jest.mock('../../app/reminder-mail', () => ({
  getReminderMailConfig: jest.fn(),
  sendReminderTest: jest.fn(),
  sendRSVPConfirmation: jest.fn(),
}));
jest.mock('../../app/logger', () => ({ warn: jest.fn(), error: jest.fn() }));

const { User, Event, RSVP, db } = require('../../app/db');
const { scheduleRsvpReminders } = require('../../app/event-reminders');
const {
  getReminderMailConfig, sendReminderTest, sendRSVPConfirmation,
} = require('../../app/reminder-mail');
const { router: userRouter } = require('../../app/api/v1/membership/user');
const { router: rsvpRouter } = require('../../app/api/v1/membership/rsvp');
const { router: settingsRouter } = require('../../app/api/v1/membership/settings');

const handlerFor = (router, path, method) => {
  const route = router.stack.find((layer) => layer.route?.path === path)?.route;
  if (!route) throw new Error(`No route registered for ${path}`);
  return route.stack.find((layer) => layer.method === method).handle;
};

const invoke = async (router, path, method, req) => {
  const res = { json: jest.fn() };
  const next = jest.fn();
  await handlerFor(router, path, method)(req, res, next);
  return { res, next };
};

const member = { uuid: 'member-uuid', email: 'member@example.org', isPending: () => false };
const admin = { ...member, isAdmin: () => true };
const nonAdmin = { ...member, isAdmin: () => false };

beforeEach(() => {
  jest.clearAllMocks();
  db.transaction.mockImplementation(async (work) => work({ LOCK: { UPDATE: 'UPDATE' } }));
  db.query.mockResolvedValue([]);
});

describe('PUT /user/event-reminder-emails', () => {
  let savedUser;

  beforeEach(() => {
    savedUser = { uuid: member.uuid, update: jest.fn().mockResolvedValue() };
    User.findOne.mockResolvedValue(savedUser);
  });

  test('opting out saves the preference and removes unsent reminders', async () => {
    const { res, next } = await invoke(userRouter, '/event-reminder-emails', 'put', {
      user: member, body: { enabled: false },
    });

    expect(next).not.toHaveBeenCalled();
    expect(savedUser.update).toHaveBeenCalledWith({ eventReminderEmailsEnabled: false }, expect.any(Object));
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query.mock.calls[0][0]).toContain('DELETE FROM "event_reminders"');
    expect(db.query.mock.calls[0][0]).toContain('"status" <> \'sent\'');
    expect(db.query.mock.calls[0][1].replacements).toEqual({ userUuid: member.uuid });
    expect(res.json).toHaveBeenCalledWith({ error: null, eventReminderEmailsEnabled: false });
  });

  test('opting back in restores future reminders for opted-in RSVPs', async () => {
    const { res, next } = await invoke(userRouter, '/event-reminder-emails', 'put', {
      user: member, body: { enabled: true },
    });

    expect(next).not.toHaveBeenCalled();
    expect(savedUser.update).toHaveBeenCalledWith({ eventReminderEmailsEnabled: true }, expect.any(Object));
    expect(db.query.mock.calls[0][0]).toContain('INSERT INTO "event_reminders"');
    expect(db.query.mock.calls[0][0]).toContain('r."emailRemindersEnabled" = TRUE');
    expect(res.json).toHaveBeenCalledWith({ error: null, eventReminderEmailsEnabled: true });
  });

  test('rejects invalid input and pending members without changing data', async () => {
    const invalid = await invoke(userRouter, '/event-reminder-emails', 'put', {
      user: member, body: { enabled: 'false' },
    });
    const pending = await invoke(userRouter, '/event-reminder-emails', 'put', {
      user: { ...member, isPending: () => true }, body: { enabled: false },
    });

    expect(invalid.next.mock.calls[0][0].status).toBe(400);
    expect(pending.next.mock.calls[0][0].status).toBe(403);
    expect(db.transaction).not.toHaveBeenCalled();
  });
});

describe('POST /rsvp/add', () => {
  const event = {
    uuid: 'event-uuid', startDate: new Date('2099-01-01T12:00:00Z'),
    getPublic: () => ({ uuid: 'event-uuid' }),
  };

  beforeEach(() => {
    Event.findOne.mockResolvedValue(event);
    RSVP.userRSVPedEvent.mockResolvedValue(false);
    RSVP.rsvpToEvent.mockResolvedValue({ id: 42 });
    sendRSVPConfirmation.mockResolvedValue();
  });

  test.each([true, false])('saves RSVP with reminder choice %s', async (enabled) => {
    const { res, next } = await invoke(rsvpRouter, '/add', 'post', {
      user: member, body: { event: { uuid: event.uuid }, emailRemindersEnabled: enabled },
    });

    expect(next).not.toHaveBeenCalled();
    expect(RSVP.rsvpToEvent).toHaveBeenCalledWith(member.uuid, event.uuid, enabled, expect.any(Object));
    expect(scheduleRsvpReminders).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(sendRSVPConfirmation).toHaveBeenCalledWith({ to: member.email, event: event.getPublic() });
    expect(res.json.mock.calls[0][0].confirmationEmailSent).toBe(true);
  });

  test('confirmation mail failure does not undo the RSVP', async () => {
    sendRSVPConfirmation.mockRejectedValue(new Error('SMTP unavailable'));
    const { res, next } = await invoke(rsvpRouter, '/add', 'post', {
      user: member, body: { event: { uuid: event.uuid }, emailRemindersEnabled: true },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: true, confirmationEmailSent: false });
  });
});

describe('admin email endpoints', () => {
  test('SMTP status is admin-only', async () => {
    getReminderMailConfig.mockReturnValue({ configured: true, host: 'smtp.example.org' });
    const denied = await invoke(settingsRouter, '/email/reminder', 'get', { user: nonAdmin });
    const allowed = await invoke(settingsRouter, '/email/reminder', 'get', { user: admin });

    expect(denied.next.mock.calls[0][0].status).toBe(403);
    expect(allowed.res.json.mock.calls[0][0].settings).toEqual({ configured: true, host: 'smtp.example.org' });
  });

  test('SMTP test only sends for admins with configured mail', async () => {
    getReminderMailConfig.mockReturnValue({ configured: false });
    const denied = await invoke(settingsRouter, '/email/test', 'post', { user: nonAdmin });
    const unconfigured = await invoke(settingsRouter, '/email/test', 'post', { user: admin });
    expect(denied.next.mock.calls[0][0].status).toBe(403);
    expect(unconfigured.res.json.mock.calls[0][0].sent).toBe(false);
    expect(sendReminderTest).not.toHaveBeenCalled();

    getReminderMailConfig.mockReturnValue({ configured: true });
    sendReminderTest.mockResolvedValue();
    const configured = await invoke(settingsRouter, '/email/test', 'post', { user: admin });
    expect(sendReminderTest).toHaveBeenCalledWith(member.email);
    expect(configured.res.json.mock.calls[0][0].sent).toBe(true);
  });
});
