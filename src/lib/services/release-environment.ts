import type {
  CustomerEnvironment,
  CustomerEnvironmentState,
  ReleaseEnvironmentScope,
} from '@/lib/db/schema';

export const CUSTOMER_ENVIRONMENT_LABELS: Record<CustomerEnvironment, string> = {
  test: 'Test',
  uat: 'UAT',
  production: 'Production',
};

export const RELEASE_ENVIRONMENT_SCOPE_LABELS: Record<ReleaseEnvironmentScope, string> = {
  test_uat: 'Test/UAT',
  production: 'Production',
};

export function isCustomerEnvironment(value: unknown): value is CustomerEnvironment {
  return value === 'test' || value === 'uat' || value === 'production';
}

export function isReleaseEnvironmentScope(value: unknown): value is ReleaseEnvironmentScope {
  return value === 'test_uat' || value === 'production';
}

export function isEnvironmentAllowed(
  scope: ReleaseEnvironmentScope,
  environment: CustomerEnvironmentState | null | undefined
): environment is CustomerEnvironment {
  if (!isCustomerEnvironment(environment)) return false;
  if (scope === 'production') return environment === 'production';
  return environment === 'test' || environment === 'uat';
}

export function customerEnvironmentLabel(environment: CustomerEnvironmentState | null | undefined) {
  return environment ? CUSTOMER_ENVIRONMENT_LABELS[environment as CustomerEnvironment] ?? 'Unassigned' : 'Unassigned';
}

export function releaseEnvironmentScopeLabel(scope: ReleaseEnvironmentScope | null | undefined) {
  return scope ? RELEASE_ENVIRONMENT_SCOPE_LABELS[scope] : 'Legacy';
}
