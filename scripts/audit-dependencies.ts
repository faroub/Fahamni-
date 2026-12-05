import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type AdvisorySeverity = 'low' | 'moderate' | 'high' | 'critical';

export interface BunAuditAdvisory {
  id: number;
  url: string;
  title: string;
  severity: AdvisorySeverity;
  vulnerable_versions: string;
  cwe?: string[];
  cvss?: {
    score: number;
    vectorString: string | null;
  };
}

export type RawBunAuditJson = Record<string, BunAuditAdvisory[]>;

export interface DocumentedAuditException {
  package: string;
  ghsaId: string;
  maxSeverity: 'moderate' | 'high';
  dependencyScope: 'runtime-unreachable' | 'dev-only';
  introducedBy: string;
  riskAssessment: string;
  justification: string;
  reviewByDate: string; // YYYY-MM-DD ISO date
  owner: string;
}

/**
 * Auditable registry of reviewed transitive dependency advisories that have no
 * compatible upstream fix available in the latest published parent packages.
 * Rules:
 * 1. CRITICAL vulnerabilities can NEVER be exempted.
 * 2. Every exception MUST declare dependencyScope, introducedBy, riskAssessment (>=20 chars),
 *    justification (>=20 chars), owner, and an ISO YYYY-MM-DD reviewByDate.
 * 3. Once current date exceeds reviewByDate, CI fails closed until re-audited or upgraded.
 * 4. Stale exceptions (matching 0 live advisories) are reported and rejected by the CLI gate
 *    so resolved exceptions are removed immediately.
 */
export const DOCUMENTED_AUDIT_EXCEPTIONS: ReadonlyArray<DocumentedAuditException> = Object.freeze([
  {
    package: '@grpc/grpc-js',
    ghsaId: 'GHSA-m9gg-hp2v-232j',
    maxSeverity: 'high',
    dependencyScope: 'runtime-unreachable',
    introducedBy: 'firebase@13.4.0 > @firebase/firestore@4.20.0 (pins ~1.9.0) > @grpc/grpc-js@1.9.16',
    riskAssessment:
      'Non-exploitable in FAHAMNI: zero production or client imports of firebase/firestore or @grpc/grpc-js server mTLS getAuthContext(); server-side firebase-admin@14.5.1 already resolves patched @grpc/grpc-js@1.14.7 (>=1.13.6).',
    justification:
      'firebase@13.4.0 is the latest published release and bundles @firebase/firestore@4.20.0 with ~1.9.0. FAHAMNI imports only firebase/app and firebase/auth on the client and persists all data in Cloud SQL PostgreSQL via pg.',
    reviewByDate: '2027-03-31',
    owner: 'security-architecture@fahamni.dz',
  },
  {
    package: 'esbuild',
    ghsaId: 'GHSA-67mh-4wv8-2f99',
    maxSeverity: 'moderate',
    dependencyScope: 'dev-only',
    introducedBy: 'drizzle-kit@0.31.11 > @esbuild-kit/esm-loader@2.6.5 > @esbuild-kit/core-utils@3.3.2 > esbuild@0.18.20',
    riskAssessment:
      'Non-exploitable in production: advisory affects esbuild HTTP dev-server mode only. drizzle-kit is a developer CLI schema tool and is never imported by server.ts or bundled into dist/.',
    justification:
      'drizzle-kit@0.31.11 is the latest published release and pins @esbuild-kit/core-utils -> ~0.18.20. FAHAMNI dev/build uses direct esbuild@^0.25.0 (0.25.12) and tsx (0.28.2).',
    reviewByDate: '2027-03-31',
    owner: 'platform-infra@fahamni.dz',
  },
  {
    package: 'glob',
    ghsaId: 'GHSA-qxr8-q827-836c',
    maxSeverity: 'moderate',
    dependencyScope: 'dev-only',
    introducedBy: 'c8@12.0.0 > test-exclude@8.0.0 > glob@13.0.7',
    riskAssessment:
      'Non-exploitable in production: c8 is a devDependencies V8 coverage reporter invoked only with static local CLI flags in CI/QA; never loaded by the Express server or browser bundle.',
    justification:
      'c8@12.0.0 is the latest published release and requires test-exclude@8.0.0 -> glob@^13.0.6. No user-controlled ignore patterns are ever passed to glob.',
    reviewByDate: '2027-03-31',
    owner: 'qa-automation@fahamni.dz',
  },
  {
    package: 'glob',
    ghsaId: 'GHSA-c6wh-w8c3-cv3g',
    maxSeverity: 'moderate',
    dependencyScope: 'dev-only',
    introducedBy: 'c8@12.0.0 > test-exclude@8.0.0 > glob@13.0.7',
    riskAssessment:
      'Non-exploitable in production: c8 is a devDependencies V8 coverage reporter invoked only with static local CLI flags in CI/QA; never loaded by the Express server or browser bundle.',
    justification:
      'c8@12.0.0 is the latest published release and requires test-exclude@8.0.0 -> glob@^13.0.6. Absolute ignore patterns are never passed on untrusted input.',
    reviewByDate: '2027-03-31',
    owner: 'qa-automation@fahamni.dz',
  },
  {
    package: 'minimatch',
    ghsaId: 'GHSA-g3hv-75wg-m249',
    maxSeverity: 'moderate',
    dependencyScope: 'dev-only',
    introducedBy: 'c8@12.0.0 > test-exclude@8.0.0 > glob@13.0.7 > minimatch@10.2.6',
    riskAssessment:
      'Non-exploitable in production: devDependencies-only V8 coverage runner (c8) matching static local repository file paths; unreachable from HTTP requests or production runtime.',
    justification:
      'c8@12.0.0 is the latest published release and pins test-exclude@8.0.0 -> minimatch@^10.2.2.',
    reviewByDate: '2027-03-31',
    owner: 'qa-automation@fahamni.dz',
  },
  {
    package: 'minimatch',
    ghsaId: 'GHSA-c859-jr93-m5j4',
    maxSeverity: 'moderate',
    dependencyScope: 'dev-only',
    introducedBy: 'c8@12.0.0 > test-exclude@8.0.0 > glob@13.0.7 > minimatch@10.2.6',
    riskAssessment:
      'Non-exploitable in production: devDependencies-only V8 coverage runner (c8); minimatch.escape() is never called on untrusted input and c8 is absent from production runtime.',
    justification:
      'c8@12.0.0 is the latest published release and pins test-exclude@8.0.0 -> minimatch@^10.2.2.',
    reviewByDate: '2027-03-31',
    owner: 'qa-automation@fahamni.dz',
  },
]);

export interface EvaluatedAdvisoryItem {
  package: string;
  ghsaId: string;
  severity: AdvisorySeverity;
  title: string;
  vulnerableVersions: string;
  url: string;
  disposition: 'BLOCKED_UNAPPROVED' | 'BLOCKED_EXPIRED_EXCEPTION' | 'EXEMPTED_DOCUMENTED' | 'INFO_LOW';
  reason: string;
}

export interface DependencyAuditEvaluationResult {
  ok: boolean;
  totalAdvisories: number;
  countsBySeverity: Record<AdvisorySeverity, number>;
  blockedAdvisories: EvaluatedAdvisoryItem[];
  exemptedAdvisories: EvaluatedAdvisoryItem[];
  informationalAdvisories: EvaluatedAdvisoryItem[];
  staleExceptions: DocumentedAuditException[];
}

const SEVERITY_RANK: Record<AdvisorySeverity, number> = {
  low: 1,
  moderate: 2,
  high: 3,
  critical: 4,
};

export function extractGhsaId(urlOrTitle: string): string {
  const match = /GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/i.exec(urlOrTitle);
  return match ? match[0] : 'UNKNOWN_GHSA';
}

export function evaluateDependencyAuditReport(
  rawReport: RawBunAuditJson,
  options?: {
    exceptions?: ReadonlyArray<DocumentedAuditException>;
    now?: Date;
    failOnUnapprovedModerate?: boolean;
    failOnStaleExceptions?: boolean;
  }
): DependencyAuditEvaluationResult {
  const exceptions = options?.exceptions ?? DOCUMENTED_AUDIT_EXCEPTIONS;
  const now = options?.now ?? new Date();
  const nowDateKey = now.toISOString().slice(0, 10);
  const failOnModerate = options?.failOnUnapprovedModerate ?? false;
  const failOnStaleExceptions = options?.failOnStaleExceptions ?? false;

  const countsBySeverity: Record<AdvisorySeverity, number> = {
    low: 0,
    moderate: 0,
    high: 0,
    critical: 0,
  };
  const blockedAdvisories: EvaluatedAdvisoryItem[] = [];
  const exemptedAdvisories: EvaluatedAdvisoryItem[] = [];
  const informationalAdvisories: EvaluatedAdvisoryItem[] = [];
  const matchedExceptionKeys = new Set<string>();

  let totalAdvisories = 0;

  for (const [pkgName, advisories] of Object.entries(rawReport)) {
    if (!Array.isArray(advisories)) continue;

    for (const adv of advisories) {
      totalAdvisories += 1;
      const severity: AdvisorySeverity =
        adv.severity === 'critical' ||
        adv.severity === 'high' ||
        adv.severity === 'moderate' ||
        adv.severity === 'low'
          ? adv.severity
          : 'high';
      countsBySeverity[severity] += 1;

      const ghsaId = extractGhsaId(adv.url || adv.title || '');

      // Critical advisories are never allowed under any exception
      if (severity === 'critical') {
        blockedAdvisories.push({
          package: pkgName,
          ghsaId,
          severity,
          title: adv.title,
          vulnerableVersions: adv.vulnerable_versions,
          url: adv.url,
          disposition: 'BLOCKED_UNAPPROVED',
          reason: 'Critical severity vulnerabilities cannot be exempted and must be patched immediately.',
        });
        continue;
      }

      const matchedException = exceptions.find(
        (ex) =>
          ex.package === pkgName &&
          ex.ghsaId.toLowerCase() === ghsaId.toLowerCase() &&
          SEVERITY_RANK[severity] <= SEVERITY_RANK[ex.maxSeverity]
      );

      if (matchedException) {
        matchedExceptionKeys.add(`${matchedException.package}::${matchedException.ghsaId.toLowerCase()}`);

        if (
          !matchedException.justification ||
          matchedException.justification.trim().length < 20 ||
          !matchedException.riskAssessment ||
          matchedException.riskAssessment.trim().length < 20 ||
          !matchedException.owner ||
          !matchedException.owner.trim()
        ) {
          blockedAdvisories.push({
            package: pkgName,
            ghsaId,
            severity,
            title: adv.title,
            vulnerableVersions: adv.vulnerable_versions,
            url: adv.url,
            disposition: 'BLOCKED_UNAPPROVED',
            reason: `Exception for ${pkgName} (${ghsaId}) is missing required justification, riskAssessment, or owner metadata.`,
          });
          continue;
        }

        if (!/^\d{4}-\d{2}-\d{2}$/.test(matchedException.reviewByDate) || matchedException.reviewByDate < nowDateKey) {
          blockedAdvisories.push({
            package: pkgName,
            ghsaId,
            severity,
            title: adv.title,
            vulnerableVersions: adv.vulnerable_versions,
            url: adv.url,
            disposition: 'BLOCKED_EXPIRED_EXCEPTION',
            reason: `Documented exception for ${pkgName} (${ghsaId}) expired on ${matchedException.reviewByDate} (current date ${nowDateKey}).`,
          });
          continue;
        }

        exemptedAdvisories.push({
          package: pkgName,
          ghsaId,
          severity,
          title: adv.title,
          vulnerableVersions: adv.vulnerable_versions,
          url: adv.url,
          disposition: 'EXEMPTED_DOCUMENTED',
          reason: `Reviewed ${matchedException.dependencyScope} exception valid until ${matchedException.reviewByDate} (owner: ${matchedException.owner}): ${matchedException.riskAssessment}`,
        });
        continue;
      }

      if (severity === 'high' || (failOnModerate && severity === 'moderate')) {
        blockedAdvisories.push({
          package: pkgName,
          ghsaId,
          severity,
          title: adv.title,
          vulnerableVersions: adv.vulnerable_versions,
          url: adv.url,
          disposition: 'BLOCKED_UNAPPROVED',
          reason: `Unapproved ${severity.toUpperCase()} vulnerability in ${pkgName} (${ghsaId}).`,
        });
        continue;
      }

      informationalAdvisories.push({
        package: pkgName,
        ghsaId,
        severity,
        title: adv.title,
        vulnerableVersions: adv.vulnerable_versions,
        url: adv.url,
        disposition: 'INFO_LOW',
        reason: `Tracked ${severity} advisory below blocking threshold.`,
      });
    }
  }

  const staleExceptions = exceptions.filter(
    (ex) => !matchedExceptionKeys.has(`${ex.package}::${ex.ghsaId.toLowerCase()}`)
  );

  return {
    ok: blockedAdvisories.length === 0 && (!failOnStaleExceptions || staleExceptions.length === 0),
    totalAdvisories,
    countsBySeverity,
    blockedAdvisories,
    exemptedAdvisories,
    informationalAdvisories,
    staleExceptions,
  };
}

export function verifyLockfileIntegrity(rootDir: string = process.cwd()): {
  ok: boolean;
  lockfilePath: string;
  errors: string[];
} {
  const errors: string[] = [];
  const lockfilePath = path.resolve(rootDir, 'bun.lock');
  const pkgJsonPath = path.resolve(rootDir, 'package.json');

  if (!fs.existsSync(pkgJsonPath)) {
    errors.push('package.json is missing.');
  }
  if (!fs.existsSync(lockfilePath)) {
    errors.push('bun.lock is missing.');
  } else {
    const stat = fs.statSync(lockfilePath);
    if (stat.size < 100) {
      errors.push('bun.lock appears truncated or empty.');
    }
  }

  return {
    ok: errors.length === 0,
    lockfilePath,
    errors,
  };
}

export function runLiveBunAuditJson(rootDir: string = process.cwd()): RawBunAuditJson {
  let stdout = '';
  try {
    stdout = execFileSync('bun', ['audit', '--json'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    // bun audit exits non-zero when advisories exist while still writing JSON to stdout
    const execErr = err as { stdout?: string | Buffer };
    if (execErr && execErr.stdout) {
      stdout = Buffer.isBuffer(execErr.stdout)
        ? execErr.stdout.toString('utf8')
        : String(execErr.stdout);
    } else {
      throw err;
    }
  }

  const trimmed = stdout.trim();
  if (!trimmed) return {};
  const firstBrace = trimmed.indexOf('{');
  const jsonSlice = firstBrace >= 0 ? trimmed.slice(firstBrace) : trimmed;
  return JSON.parse(jsonSlice) as RawBunAuditJson;
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const lockCheck = verifyLockfileIntegrity();
  if (!lockCheck.ok) {
    console.error(
      JSON.stringify({
        event: 'dependency_lockfile_check_failed',
        errors: lockCheck.errors,
      })
    );
    process.exit(1);
  }

  const rawReport = runLiveBunAuditJson();
  const evaluation = evaluateDependencyAuditReport(rawReport, {
    failOnUnapprovedModerate: true,
    failOnStaleExceptions: true,
  });

  console.log(
    JSON.stringify({
      event: evaluation.ok ? 'dependency_audit_gate_passed' : 'dependency_audit_gate_failed',
      totalAdvisories: evaluation.totalAdvisories,
      countsBySeverity: evaluation.countsBySeverity,
      blockedCount: evaluation.blockedAdvisories.length,
      exemptedCount: evaluation.exemptedAdvisories.length,
      staleExceptionCount: evaluation.staleExceptions.length,
      exemptedAdvisories: evaluation.exemptedAdvisories.map((item) => ({
        package: item.package,
        ghsaId: item.ghsaId,
        severity: item.severity,
        reason: item.reason,
      })),
      staleExceptions: evaluation.staleExceptions.map((ex) => ({
        package: ex.package,
        ghsaId: ex.ghsaId,
      })),
      blockedAdvisories: evaluation.blockedAdvisories,
    })
  );

  if (!evaluation.ok) {
    process.exit(1);
  }
}
