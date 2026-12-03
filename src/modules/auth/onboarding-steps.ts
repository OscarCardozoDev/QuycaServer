/**
 * Pasos pendientes del alta, en el orden en que hay que resolverlos.
 *
 * Son NOMBRES DE ESTADO PENDIENTE, no pantallas ni rutas: el backend no
 * conoce la forma del wizard. El frontend mapea cada uno a un componente.
 *
 * Reemplazan a los booleanos hasProfile/hasGroup/isEmailVerified, que ya eran
 * una lista de pasos disfrazada y encima incompleta — por eso el director caía
 * en "crear perfil" teniendo perfil. Ver
 * obsidian/Decisiones/Pasos-de-Onboarding-desde-el-Backend.md
 */
export const ONBOARDING_STEPS = [
  'verify-email',
  'create-profile',
  'complete-profile',
  'choose-platform-group',
  'choose-plan',
  'venue',
  'accept-invitation',
] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export interface OnboardingState {
  isEmailVerified: boolean;
  hasProfile: boolean;
  /** El perfil existe pero le falta teléfono o género (el director recién registrado, AB#218). */
  profileIncomplete: boolean;
  hasPendingInvitation: boolean;
  /** Tiene alguna membresía activa con el permiso `institution.plan`. */
  isRector: boolean;
  /** Director cuya institución todavía no decidió plan (planChosenAt null). */
  institutionNeedsPlan: boolean;
  /** Su institución VENUE todavía no tiene el primer espacio ni saltó el paso (`pendingVenueKind`). */
  venueStepPending: boolean;
  /** Ya pertenece a algún grupo de quyca-platform. */
  hasPlatformGroup: boolean;
}

export function resolveOnboardingSteps(
  state: OnboardingState,
): OnboardingStep[] {
  const steps: OnboardingStep[] = [];

  if (!state.isEmailVerified) steps.push('verify-email');
  if (!state.hasProfile) steps.push('create-profile');
  else if (state.profileIncomplete) steps.push('complete-profile');

  // La invitación gana: un profesor invitado no debe ser empujado a elegir
  // una disciplina artística de plataforma para poder llegar a su invitación.
  if (state.hasPendingInvitation) {
    steps.push('accept-invitation');
    return steps;
  }

  if (state.isRector) {
    if (state.institutionNeedsPlan) steps.push('choose-plan');
    if (state.venueStepPending) steps.push('venue');
    return steps;
  }

  if (!state.hasPlatformGroup) steps.push('choose-platform-group');

  return steps;
}
