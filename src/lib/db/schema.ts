import { sqliteTable, integer, text, uniqueIndex, index, primaryKey } from 'drizzle-orm/sqlite-core';
import { relations } from 'drizzle-orm';

// ==================== Clusters ====================
export const clusters = sqliteTable('clusters', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  kubeconfigPath: text('kubeconfig_path'),
  description: text('description'),
  isActive: integer('is_active', { mode: 'boolean' }).default(true),
  metadata: text('metadata', { mode: 'json' }).$type<Record<string, any>>(),
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
});

export const clustersRelations = relations(clusters, ({ many }) => ({
  customers: many(customers),
}));

// ==================== Customers ====================
export const customers = sqliteTable('customers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  clusterId: integer('cluster_id').notNull().references(() => clusters.id, { onDelete: 'restrict' }),
  namespace: text('namespace').notNull(),
  name: text('name').notNull(),
  environment: text('environment', { enum: ['test', 'uat', 'production', 'unassigned'] }).notNull().default('unassigned'),
  description: text('description'),
  websiteUrl: text('website_url'),
  isActive: integer('is_active', { mode: 'boolean' }).default(true),
  metadata: text('metadata', { mode: 'json' }).$type<Record<string, any>>(),
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
}, (table) => ({
  uniqueNamespacePerCluster: uniqueIndex('unique_namespace_per_cluster')
    .on(table.clusterId, table.namespace),
  environmentIdx: index('idx_customers_environment').on(table.environment),
}));

export const customersRelations = relations(customers, ({ one, many }) => ({
  cluster: one(clusters, { fields: [customers.clusterId], references: [clusters.id] }),
  steps: many(customerSteps),
  executionConfigs: many(customerExecutionConfigs),
}));

// ==================== Releases ====================
export const releases = sqliteTable('releases', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  type: text('type', { enum: ['onboarding', 'release', 'hotfix'] }).notNull(),
  status: text('status', { enum: ['draft', 'active', 'archived'] }).default('draft'),
  environmentScope: text('environment_scope', { enum: ['test_uat', 'production'] }),
  versionNumber: text('version_number'),
  releaseDate: integer('release_date', { mode: 'timestamp' }),
  description: text('description'),
  metadata: text('metadata', { mode: 'json' }).$type<Record<string, any>>(),
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
});

export const releasesRelations = relations(releases, ({ many }) => ({
  templates: many(stepTemplates),
  customerSteps: many(customerSteps),
  enrolledCustomers: many(releaseCustomers),
}));

// ==================== Step Templates ====================
export const stepTemplates = sqliteTable('step_templates', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  releaseId: integer('release_id').notNull().references(() => releases.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  category: text('category', { enum: ['deploy', 'verify'] }).notNull(),
  type: text('type', { enum: ['bash', 'sql', 'rest', 'script', 'text', 'jenkins', 'configmap', 'checklist'] }).notNull(),
  content: text('content').notNull(),
  orderIndex: integer('order_index').notNull(),
  description: text('description'),
  // Metadata for automated execution
  executionConfig: text('execution_config', { mode: 'json' }).$type<StepExecutionConfig>(),
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
}, (table) => ({
  uniqueOrderPerReleaseCategory: uniqueIndex('unique_order_per_release_category')
    .on(table.releaseId, table.category, table.orderIndex),
}));

export const stepTemplatesRelations = relations(stepTemplates, ({ one, many }) => ({
  release: one(releases, { fields: [stepTemplates.releaseId], references: [releases.id] }),
  customerSteps: many(customerSteps),
  collectionScopes: many(stepTemplateCollections),
}));

// ==================== Customer Steps ====================
export const customerSteps = sqliteTable('customer_steps', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  releaseId: integer('release_id').notNull().references(() => releases.id, { onDelete: 'cascade' }),
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
  templateId: integer('template_id').references(() => stepTemplates.id, { onDelete: 'set null' }),
  
  // Copied/Overridden fields
  name: text('name').notNull(),
  category: text('category', { enum: ['deploy', 'verify'] }).notNull(),
  type: text('type', { enum: ['bash', 'sql', 'rest', 'script', 'text', 'jenkins', 'configmap', 'checklist'] }).notNull(),
  content: text('content').notNull(),
  orderIndex: integer('order_index').notNull(),

  // Checklist steps: content holds items (one per line); this stores the
  // indexes of completed items. Reset when content is overridden/reset.
  checklistState: text('checklist_state', { mode: 'json' }).$type<number[]>(),

  // Execution tracking
  status: text('status', { enum: ['pending', 'running', 'done', 'failed', 'skipped', 'reverted'] }).default('pending'),
  executedAt: integer('executed_at', { mode: 'timestamp' }),
  executedBy: text('executed_by'),
  skipReason: text('skip_reason'),
  notes: text('notes'),
  
  // Flags
  isCustom: integer('is_custom', { mode: 'boolean' }).default(false),
  isOverridden: integer('is_overridden', { mode: 'boolean' }).default(false),
  isEligible: integer('is_eligible', { mode: 'boolean' }).notNull().default(true),
  
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
}, (table) => ({
  // Ensure unique steps per customer per release
  uniqueCustomerStep: uniqueIndex('unique_customer_step')
    .on(table.releaseId, table.customerId, table.templateId),
}));

export const customerStepsRelations = relations(customerSteps, ({ one, many }) => ({
  release: one(releases, { fields: [customerSteps.releaseId], references: [releases.id] }),
  customer: one(customers, { fields: [customerSteps.customerId], references: [customers.id] }),
  template: one(stepTemplates, { fields: [customerSteps.templateId], references: [stepTemplates.id] }),
  executions: many(stepExecutions),
}));

// ==================== Customer Execution Configs ====================
// Configuration for automated execution per customer
export const customerExecutionConfigs = sqliteTable('customer_execution_configs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
  
  // SQL execution config
  sqlConfig: text('sql_config', { mode: 'json' }).$type<{
    namespace: string;
    podSelector: string;
    containerName?: string;
    sqlClient: 'psql' | 'mysql' | 'mongosh' | 'redis-cli';
    connectionEnvVar: string;
  }>(),
  
  // REST execution config
  restConfig: text('rest_config', { mode: 'json' }).$type<{
    namespace: string;
    podSelector: string;
    containerName?: string;
    baseUrl?: string;
  }>(),
  
  // Script execution config
  scriptConfig: text('script_config', { mode: 'json' }).$type<{
    namespace: string;
    podSelector: string;
    containerName?: string;
    workingDir?: string;
  }>(),
  
  // Jenkins execution config (per-customer view/job mapping)
  jenkinsConfig: text('jenkins_config', { mode: 'json' }).$type<{
    view?: string;
    job?: string;
    serviceParam?: string;
    branchParam?: string;
    servicePodMap?: Record<string, string>;
  }>(),

  // Per-step target overrides for automated execution,
  // keyed by templateId (or customerStep id for custom steps)
  stepOverrides: text('step_overrides', { mode: 'json' }).$type<Record<string, StepTargetOverride>>(),
  
  isActive: integer('is_active', { mode: 'boolean' }).default(true),
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
}, (table) => ({
  uniqueCustomer: uniqueIndex('unique_customer_execution_config')
    .on(table.customerId),
}));

export const customerExecutionConfigsRelations = relations(customerExecutionConfigs, ({ one }) => ({
  customer: one(customers, { fields: [customerExecutionConfigs.customerId], references: [customers.id] }),
}));

// ==================== Step Executions ====================
// History of automated step executions
export const stepExecutions = sqliteTable('step_executions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  stepId: integer('step_id').notNull().references(() => customerSteps.id, { onDelete: 'cascade' }),
  customerId: integer('customer_id').notNull().references(() => customers.id),
  releaseId: integer('release_id').notNull().references(() => releases.id),
  
  // Execution details
  type: text('type', { enum: ['sql', 'rest', 'script', 'jenkins'] }).notNull(),
  status: text('status', { enum: ['running', 'completed', 'failed', 'cancelled', 'timeout'] }).notNull(),
  
  // Request details (stored for audit)
  request: text('request', { mode: 'json' }).notNull(),
  
  // Result
  exitCode: integer('exit_code'),
  stdout: text('stdout'),
  stderr: text('stderr'),
  
  // Type-specific results
  sqlResult: text('sql_result', { mode: 'json' }),
  restResult: text('rest_result', { mode: 'json' }),
  scriptResult: text('script_result', { mode: 'json' }),
  
  // Metadata
  startedAt: integer('started_at', { mode: 'timestamp' }).notNull(),
  completedAt: integer('completed_at', { mode: 'timestamp' }),
  duration: integer('duration'), // milliseconds
  
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
}, (table) => ({
  stepIdx: index('step_executions_step_idx').on(table.stepId),
  statusIdx: index('step_executions_status_idx').on(table.status),
  createdIdx: index('step_executions_created_idx').on(table.createdAt),
}));

export const stepExecutionsRelations = relations(stepExecutions, ({ one }) => ({
  step: one(customerSteps, { fields: [stepExecutions.stepId], references: [customerSteps.id] }),
  customer: one(customers, { fields: [stepExecutions.customerId], references: [customers.id] }),
  release: one(releases, { fields: [stepExecutions.releaseId], references: [releases.id] }),
}));

// ==================== Jenkins Settings ====================
// Singleton connection settings (one row, enforced by convention in the actions)
export const jenkinsSettings = sqliteTable('jenkins_settings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  baseUrl: text('base_url').notNull(),
  username: text('username'),
  apiToken: text('api_token'),
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
});

// ==================== Grafana Settings (singleton row) ====================
export const grafanaSettings = sqliteTable('grafana_settings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  baseUrl: text('base_url').notNull(),
  datasourceUid: text('datasource_uid'),
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
});

// ==================== ConfigMap Edits ====================
// Most recent ConfigMap edit per (cluster, namespace, configmap) — last-edit cache
export const configMapEdits = sqliteTable('config_map_edits', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kubeContext: text('kube_context').notNull(),     // cluster name
  namespace: text('namespace').notNull(),
  configMapName: text('config_map_name').notNull(),
  deploymentName: text('deployment_name'),
  patch: text('patch', { mode: 'json' }).$type<{
    set: Record<string, string>;
    delete: string[];
    before?: Record<string, string>;
  }>().notNull(),
  rolloutRestart: integer('rollout_restart', { mode: 'boolean' }).notNull().default(false),
  editedAt: integer('edited_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  uniqueConfigMapEdit: uniqueIndex('unique_config_map_edit')
    .on(table.kubeContext, table.namespace, table.configMapName),
}));

/** Where a ConfigMap edit originated (`init` = pre-edit baseline when history was empty) */
export type ConfigMapEditSource = 'pods-ui' | 'release-step' | 'auto-runner' | 'init';

/** Patch recorded in history / last-edit cache */
export type ConfigMapEditPatch = {
  set: Record<string, string>;
  delete: string[];
  /** Previous values for keys in set/delete (omitted for brand-new keys) */
  before?: Record<string, string>;
};

// Append-only audit trail of ConfigMap env/key changes
export const configMapEditHistory = sqliteTable('config_map_edit_history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kubeContext: text('kube_context').notNull(),
  namespace: text('namespace').notNull(),
  configMapName: text('config_map_name').notNull(),
  deploymentName: text('deployment_name'),
  patch: text('patch', { mode: 'json' }).$type<ConfigMapEditPatch>().notNull(),
  rolloutRestart: integer('rollout_restart', { mode: 'boolean' }).notNull().default(false),
  source: text('source').$type<ConfigMapEditSource>().notNull(),
  releaseId: integer('release_id'),
  stepId: integer('step_id'),
  editedAt: integer('edited_at', { mode: 'timestamp' }).notNull(),
}, (table) => ({
  historyLookupIdx: index('idx_config_map_edit_history_lookup')
    .on(table.kubeContext, table.namespace, table.configMapName, table.editedAt),
}));

// ==================== Release Customers (enrollment) ====================
export const releaseCustomers = sqliteTable('release_customers', {
  releaseId: integer('release_id').notNull().references(() => releases.id, { onDelete: 'cascade' }),
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
  environment: text('environment', { enum: ['test', 'uat', 'production'] }),
  enrolledAt: integer('enrolled_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
}, (table) => ({
  pk: primaryKey({ columns: [table.releaseId, table.customerId] }),
  environmentIdx: index('idx_release_customers_release_environment')
    .on(table.releaseId, table.environment),
}));

export const releaseCustomersRelations = relations(releaseCustomers, ({ one }) => ({
  release: one(releases, { fields: [releaseCustomers.releaseId], references: [releases.id] }),
  customer: one(customers, { fields: [releaseCustomers.customerId], references: [customers.id] }),
}));

// ==================== Customer Collections ====================
// Named, reusable sets of customers (e.g. "Service A customers") used to
// quickly select members when activating a release or adding customers.
export const customerCollections = sqliteTable('customer_collections', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  description: text('description'),
  isActive: integer('is_active', { mode: 'boolean' }).default(true),
  createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
});

export const customerCollectionsRelations = relations(customerCollections, ({ many }) => ({
  members: many(collectionCustomers),
  stepTemplates: many(stepTemplateCollections),
}));

export const collectionCustomers = sqliteTable('collection_customers', {
  collectionId: integer('collection_id').notNull().references(() => customerCollections.id, { onDelete: 'cascade' }),
  customerId: integer('customer_id').notNull().references(() => customers.id, { onDelete: 'cascade' }),
  addedAt: integer('added_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
}, (table) => ({
  pk: primaryKey({ columns: [table.collectionId, table.customerId] }),
}));

export const collectionCustomersRelations = relations(collectionCustomers, ({ one }) => ({
  collection: one(customerCollections, { fields: [collectionCustomers.collectionId], references: [customerCollections.id] }),
  customer: one(customers, { fields: [collectionCustomers.customerId], references: [customers.id] }),
}));

export const stepTemplateCollections = sqliteTable('step_template_collections', {
  templateId: integer('template_id').notNull().references(() => stepTemplates.id, { onDelete: 'cascade' }),
  collectionId: integer('collection_id').notNull().references(() => customerCollections.id, { onDelete: 'restrict' }),
}, (table) => ({
  pk: primaryKey({ columns: [table.templateId, table.collectionId] }),
  collectionIdx: index('idx_step_template_collections_collection').on(table.collectionId),
}));

export const stepTemplateCollectionsRelations = relations(stepTemplateCollections, ({ one }) => ({
  template: one(stepTemplates, { fields: [stepTemplateCollections.templateId], references: [stepTemplates.id] }),
  collection: one(customerCollections, { fields: [stepTemplateCollections.collectionId], references: [customerCollections.id] }),
}));

// ==================== Types ====================
export type Cluster = typeof clusters.$inferSelect;
export type NewCluster = typeof clusters.$inferInsert;

export type Customer = typeof customers.$inferSelect;
export type NewCustomer = typeof customers.$inferInsert;

export type Release = typeof releases.$inferSelect;
export type NewRelease = typeof releases.$inferInsert;

export type StepTemplate = typeof stepTemplates.$inferSelect;
export type NewStepTemplate = typeof stepTemplates.$inferInsert;

export type CustomerStep = typeof customerSteps.$inferSelect;
export type NewCustomerStep = typeof customerSteps.$inferInsert;

export type CustomerExecutionConfig = typeof customerExecutionConfigs.$inferSelect;
export type NewCustomerExecutionConfig = typeof customerExecutionConfigs.$inferInsert;

export type StepExecution = typeof stepExecutions.$inferSelect;
export type NewStepExecution = typeof stepExecutions.$inferInsert;

export type ReleaseCustomer = typeof releaseCustomers.$inferSelect;
export type NewReleaseCustomer = typeof releaseCustomers.$inferInsert;

export type CustomerCollection = typeof customerCollections.$inferSelect;
export type NewCustomerCollection = typeof customerCollections.$inferInsert;

export type CollectionCustomer = typeof collectionCustomers.$inferSelect;
export type NewCollectionCustomer = typeof collectionCustomers.$inferInsert;

export type StepTemplateCollection = typeof stepTemplateCollections.$inferSelect;
export type NewStepTemplateCollection = typeof stepTemplateCollections.$inferInsert;

export type ConfigMapEdit = typeof configMapEdits.$inferSelect;
export type NewConfigMapEdit = typeof configMapEdits.$inferInsert;

export type ConfigMapEditHistory = typeof configMapEditHistory.$inferSelect;
export type NewConfigMapEditHistory = typeof configMapEditHistory.$inferInsert;

export type JenkinsSettings = typeof jenkinsSettings.$inferSelect;
export type NewJenkinsSettings = typeof jenkinsSettings.$inferInsert;

export type StepCategory = 'deploy' | 'verify';
export type StepType = 'bash' | 'sql' | 'rest' | 'script' | 'text' | 'jenkins' | 'configmap' | 'checklist';
export type ReleaseType = 'onboarding' | 'release' | 'hotfix';
export type ReleaseStatus = 'draft' | 'active' | 'archived';
export type CustomerEnvironment = 'test' | 'uat' | 'production';
export type CustomerEnvironmentState = CustomerEnvironment | 'unassigned';
export type ReleaseEnvironmentScope = 'test_uat' | 'production';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'reverted';
export type ExecutionStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'timeout';
export type ExecutionType = 'sql' | 'rest' | 'script' | 'jenkins';

// ==================== Automation config shapes ====================
// stepTemplates.executionConfig: per-step defaults for automated execution
export interface StepExecutionConfig {
  /** bash/sql/script/rest/configmap target */
  target?: {
    /** stable deployment/service name (e.g. "aldebaran") — resolved to a pod at run time */
    deployment?: string;
    /** label selector (e.g. "app=my-service"); used directly when deployment is unset */
    podSelector?: string;
    containerName?: string;
  };
  /** jenkins defaults */
  jenkins?: {
    service?: string;
    branch?: string;
    branchByEnvironment?: Partial<Record<CustomerEnvironment, string>>;
  };
  /** script interpreter (default 'sh') */
  script?: {
    interpreter?: 'sh' | 'bash' | 'python' | 'node';
  };
  /** configmap behavior */
  configmap?: {
    /** target ConfigMap; when unset, the deployment's single ConfigMap is used */
    configMapName?: string;
    rolloutRestart?: boolean;
  };
}

// customerExecutionConfigs.stepOverrides: per-customer per-step target overrides,
// keyed by templateId (or customerStep id for custom steps)
export interface StepTargetOverride {
  deployment?: string;
  podSelector?: string;
  containerName?: string;
  jenkinsService?: string;
  jenkinsBranch?: string;
}
