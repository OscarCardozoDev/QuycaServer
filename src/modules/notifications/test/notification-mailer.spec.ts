/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- mocks de jest */
import { NotificationMailer } from '../notification-mailer';

const send = jest.fn();
jest.mock('resend', () => ({ Resend: jest.fn(() => ({ emails: { send } })) }));

const CONFIG: Record<string, string> = {
  'config.emailFrom': 'avisos@quyca.art',
  'config.resendKey': 're_test',
  'config.frontendUrl': 'https://quyca.art/',
};

function setup(rows: any[], muted = false) {
  const prisma: any = {
    notification: {
      findMany: jest.fn().mockResolvedValue(rows),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    credentials: { findUnique: jest.fn().mockResolvedValue({ mail: 'ana@x.co' }) },
  };
  const notifications: any = { emailMuted: jest.fn().mockResolvedValue(muted) };
  const mailer = new NotificationMailer(prisma, notifications, {} as any, {
    get: (k: string) => CONFIG[k],
  } as any);
  jest.spyOn((mailer as any).logger, 'error').mockImplementation(() => undefined);
  return { prisma, mailer };
}

const row = (uid: string, extra: Partial<Record<string, unknown>> = {}) => ({
  uid,
  userId: 'ana',
  type: 'class.cancelled',
  data: { groupName: 'Guitarra II', date: '2026-12-04', startTime: '07:00', reason: 'Mantenimiento' },
  readAt: null,
  emailAttempts: 0,
  institution: { name: 'USTA' },
  ...extra,
});

describe('NotificationMailer.pass', () => {
  beforeEach(() => send.mockReset());

  it('varias pendientes de la misma persona salen en un solo correo', async () => {
    send.mockResolvedValue({ error: null });
    const { prisma, mailer } = setup([row('n1'), row('n2')]);

    await mailer.pass();

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'ana@x.co', subject: 'Tienes 2 avisos en Quyca' });
    expect(send.mock.calls[0][0].text).toContain('https://quyca.art/dashboard/configuraciones');
    expect(prisma.notification.updateMany).toHaveBeenCalledWith({
      where: { uid: { in: ['n1', 'n2'] } },
      data: { emailStatus: 'SENT' },
    });
  });

  it('si ya se leyó en la app o la categoría está apagada, se omite', async () => {
    const leida = setup([row('n1', { readAt: new Date() })]);
    await leida.mailer.pass();
    const apagada = setup([row('n2')], true);
    await apagada.mailer.pass();

    expect(send).not.toHaveBeenCalled();
    expect(leida.prisma.notification.updateMany.mock.calls[0][0].data).toEqual({ emailStatus: 'SKIPPED' });
    expect(apagada.prisma.notification.updateMany.mock.calls[0][0].data).toEqual({ emailStatus: 'SKIPPED' });
  });

  it('Resend caído: reintenta y al tercer fallo queda FAILED', async () => {
    send.mockResolvedValue({ error: { message: 'down' } });
    const primera = setup([row('n1')]);
    await primera.mailer.pass();
    const tercera = setup([row('n1', { emailAttempts: 2 })]);
    await tercera.mailer.pass();

    expect(primera.prisma.notification.update.mock.calls[0][0].data).toMatchObject({
      emailAttempts: 1,
      emailStatus: 'PENDING',
    });
    expect(tercera.prisma.notification.update.mock.calls[0][0].data).toMatchObject({
      emailAttempts: 3,
      emailStatus: 'FAILED',
    });
  });
});
