import type {
  CustomerEnvironment,
  ReleaseEnvironmentScope,
  StepExecutionConfig,
  StepTargetOverride,
} from '@/lib/db/schema';
import { isEnvironmentAllowed } from '@/lib/services/release-environment';

export type JenkinsBranchSource =
  | 'explicit'
  | 'customer-override'
  | 'environment-rule'
  | 'template-default'
  | 'last-deploy'
  | 'jenkins-default'
  | 'jenkins-choice'
  | 'none';

export type JenkinsResolutionErrorCode =
  | 'ENVIRONMENT_REQUIRED'
  | 'RELEASE_SCOPE_REQUIRED'
  | 'ENVIRONMENT_BRANCH_MISSING';

export class JenkinsResolutionError extends Error {
  constructor(public code: JenkinsResolutionErrorCode, message: string) {
    super(message);
    this.name = 'JenkinsResolutionError';
  }
}

export interface JenkinsResolutionInput {
  releaseScope: ReleaseEnvironmentScope | null;
  environment: CustomerEnvironment | null;
  jenkinsConfig?: StepExecutionConfig['jenkins'];
  customerOverride?: Pick<StepTargetOverride, 'jenkinsService' | 'jenkinsBranch'>;
  explicitService?: string;
  explicitBranch?: string;
  lastDeployment?: {
    service?: string | null;
    branch?: string | null;
  } | null;
  jenkinsDefaultBranch?: string | null;
  jenkinsBranchChoices?: string[] | null;
  servicePodMap?: Record<string, string>;
  allowFirstChoice?: boolean;
}

export interface ResolvedJenkinsTarget {
  service?: string;
  branch: string;
  source: JenkinsBranchSource;
  environmentBranch?: string;
}

const SOURCE_LABELS: Record<JenkinsBranchSource, string> = {
  explicit: 'manual selection',
  'customer-override': 'customer override',
  'environment-rule': 'environment rule',
  'template-default': 'template default',
  'last-deploy': 'last deploy',
  'jenkins-default': 'Jenkins default',
  'jenkins-choice': 'first Jenkins choice',
  none: 'no branch parameter',
};

function clean(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

export function jenkinsBranchSourceLabel(source: JenkinsBranchSource) {
  return SOURCE_LABELS[source];
}

export function mapJenkinsServiceName(service: string, servicePodMap?: Record<string, string>) {
  if (!servicePodMap || service in servicePodMap) return service;
  return Object.keys(servicePodMap).find((job) => servicePodMap[job] === service) ?? service;
}

export function resolveJenkinsTarget(input: JenkinsResolutionInput): ResolvedJenkinsTarget {
  const configuredService = clean(input.explicitService)
    ?? clean(input.customerOverride?.jenkinsService)
    ?? clean(input.jenkinsConfig?.service)
    ?? clean(input.lastDeployment?.service);
  const service = configuredService
    ? mapJenkinsServiceName(configuredService, input.servicePodMap)
    : undefined;
  const environmentBranch = input.environment
    ? clean(input.jenkinsConfig?.branchByEnvironment?.[input.environment])
    : undefined;

  const explicit = clean(input.explicitBranch);
  if (explicit) return { service, branch: explicit, source: 'explicit', environmentBranch };

  const customerOverride = clean(input.customerOverride?.jenkinsBranch);
  if (customerOverride) {
    return { service, branch: customerOverride, source: 'customer-override', environmentBranch };
  }

  const branchMap = input.jenkinsConfig?.branchByEnvironment;
  if (branchMap !== undefined) {
    if (!input.releaseScope) {
      throw new JenkinsResolutionError(
        'RELEASE_SCOPE_REQUIRED',
        'Classify this legacy release before using environment-based Jenkins branches.'
      );
    }
    if (!input.environment || !isEnvironmentAllowed(input.releaseScope, input.environment)) {
      throw new JenkinsResolutionError(
        'ENVIRONMENT_REQUIRED',
        'A valid release enrollment environment is required to resolve the Jenkins branch.'
      );
    }
    if (!environmentBranch) {
      throw new JenkinsResolutionError(
        'ENVIRONMENT_BRANCH_MISSING',
        `No Jenkins branch is configured for the ${input.environment.toUpperCase()} environment. Add the environment branch instead of falling back to another branch.`
      );
    }
    return { service, branch: environmentBranch, source: 'environment-rule', environmentBranch };
  }

  const templateDefault = clean(input.jenkinsConfig?.branch);
  if (templateDefault) return { service, branch: templateDefault, source: 'template-default', environmentBranch };

  const lastBranch = clean(input.lastDeployment?.branch);
  const lastService = clean(input.lastDeployment?.service);
  const mappedLastService = lastService ? mapJenkinsServiceName(lastService, input.servicePodMap) : undefined;
  if (lastBranch && mappedLastService && mappedLastService === service) {
    return { service, branch: lastBranch, source: 'last-deploy', environmentBranch };
  }

  const jenkinsDefault = clean(input.jenkinsDefaultBranch);
  if (jenkinsDefault) return { service, branch: jenkinsDefault, source: 'jenkins-default', environmentBranch };

  if (input.allowFirstChoice) {
    const firstChoice = clean(input.jenkinsBranchChoices?.[0]);
    if (firstChoice) return { service, branch: firstChoice, source: 'jenkins-choice', environmentBranch };
  }

  return { service, branch: '', source: 'none', environmentBranch };
}
