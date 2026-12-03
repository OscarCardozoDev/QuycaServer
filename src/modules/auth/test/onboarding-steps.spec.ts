import { resolveOnboardingSteps, OnboardingState } from '../onboarding-steps';

const base: OnboardingState = {
  isEmailVerified: true,
  hasProfile: true,
  profileIncomplete: false,
  hasPendingInvitation: false,
  isRector: false,
  institutionNeedsPlan: false,
  venueStepPending: false,
  hasPlatformGroup: true,
};

describe('resolveOnboardingSteps', () => {
  it('director recién registrado: completar teléfono y género antes del plan (AB#218)', () => {
    expect(
      resolveOnboardingSteps({ ...base, profileIncomplete: true, isRector: true, institutionNeedsPlan: true }),
    ).toEqual(['complete-profile', 'choose-plan']);
  });

  it('sin perfil no pide completarlo: lo crea', () => {
    expect(resolveOnboardingSteps({ ...base, hasProfile: false, profileIncomplete: true })).toEqual(['create-profile']);
  });

  it('artista nuevo: verificar, perfil y grupo de plataforma', () => {
    expect(
      resolveOnboardingSteps({
        ...base,
        isEmailVerified: false,
        hasProfile: false,
        hasPlatformGroup: false,
      }),
    ).toEqual(['verify-email', 'create-profile', 'choose-platform-group']);
  });

  it('director nuevo: verificar y elegir plan, sin crear perfil ni grupo', () => {
    expect(
      resolveOnboardingSteps({
        ...base,
        isEmailVerified: false,
        isRector: true,
        institutionNeedsPlan: true,
        hasPlatformGroup: false,
      }),
    ).toEqual(['verify-email', 'choose-plan']);
  });

  it('invitado nuevo: verificar, perfil y aceptar la invitación', () => {
    expect(
      resolveOnboardingSteps({
        ...base,
        isEmailVerified: false,
        hasProfile: false,
        hasPendingInvitation: true,
        hasPlatformGroup: false,
      }),
    ).toEqual(['verify-email', 'create-profile', 'accept-invitation']);
  });

  // El caso que más importa: POST /user/create le da membresía en
  // quyca-platform a TODO el que se registra, incluido el profesor invitado.
  // Por membresía sola no se distingue de un autodidacta.
  it('la invitación pendiente gana sobre el grupo de plataforma', () => {
    expect(
      resolveOnboardingSteps({
        ...base,
        hasPendingInvitation: true,
        hasPlatformGroup: false,
      }),
    ).toEqual(['accept-invitation']);
  });

  it('artista que ya eligió grupo: nada pendiente', () => {
    expect(resolveOnboardingSteps(base)).toEqual([]);
  });

  it('director de un espacio con el paso pendiente: venue; sin pendiente, nada', () => {
    const venue = { ...base, isRector: true };
    expect(resolveOnboardingSteps({ ...venue, venueStepPending: true })).toEqual(['venue']);
    expect(resolveOnboardingSteps(venue)).toEqual([]);
  });

  it('el paso venue no le sale a quien no administra una institución', () => {
    expect(resolveOnboardingSteps({ ...base, venueStepPending: true })).toEqual([]);
  });

  it('director que ya eligió plan: nada pendiente', () => {
    expect(
      resolveOnboardingSteps({ ...base, isRector: true, institutionNeedsPlan: false }),
    ).toEqual([]);
  });

  it('director no recibe el paso de grupo de plataforma aunque no tenga ninguno', () => {
    expect(
      resolveOnboardingSteps({ ...base, isRector: true, hasPlatformGroup: false }),
    ).toEqual([]);
  });

  it('correo sin verificar siempre va primero', () => {
    const steps = resolveOnboardingSteps({ ...base, isEmailVerified: false });
    expect(steps[0]).toBe('verify-email');
  });
});
