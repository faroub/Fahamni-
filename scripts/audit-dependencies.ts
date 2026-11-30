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
  introducedBy: string;
  justification: string;
  reviewByDate: string; // YYYY-MM-DD ISO date
  owner: string;
}

/**
 * Auditable registry of reviewed transitive dependency advisories.
 * Rules:
 * 1. CRITICAL vulnerabilities can NEVER be exempted.
 * 2. Every exception MUST declare a non-empty justification and an ISO reviewByDate.
 * 3. Once current date exceeds reviewByDate, CI fails closed until re-audited or upgraded.
 */
export const DOCUMENTED_AUDIT_EXCEPTIONS: ReadonlyArray<DocumentedAuditException> = Object.freeze([
  {
    package: '@grpc/grpc-js',
    ghsaId: 'GHSA-m9gg-hp2v-232j',
    maxSeverity: 'high',
    introducedBy: 'firebase@13.4.0 > @firebase/firestore-compat > @firebase/firestore > @grpc/grpc-js@1.9.16',
    justification:
      'FAHAMNI uses Firebase Authentication and Cloud SQL PostgreSQL (via pg); Firestore gRPC client and server TLS getAuthContext() are never imported, bundled, or executed at runtime. Server-side firebase-admin@14.5.1 already resolves @grpc/grpc-js@1.14.7 (>=1.13.6).',
    reviewByDate: '2027-03-31',
    owner: 'security-architecture@fahamni.dz',
  },
  {
    package: 'esbuild',
    ghsaId: 'GHSA-67mh-4wv8-2f99',
    maxSeverity: 'moderate',
    introducedBy: 'drizzle-kit@0.31.11 > @esbuild-kit/esm-loader > esbuild@0.18.20',
    justification:
      'Affects esbuild dev-server mode only. drizzle-kit is a CLI schema tool and never starts an esbuild HTTP dev server; FAHAMNI dev/build uses direct esbuild@^0.25.0 and vite@^8.3.0.',
    reviewByDate: '2027-03-31',
    owner: 'platform-infra@fahamni.dz',
  },
  {
    package: 'glob',
    ghsaId: 'GHSA-3g3m-2fjr-6pw4',
    maxSeverity: 'moderate',
    introducedBy: 'c8@12.0.0 > test-exclude > glob@13.0.7',
    justification:
      'Dev/test-only V8 coverage runner (c8); never loaded by the production Express server or client bundle.',
    reviewByDate: '2027-03-31',
    owner: 'qa-automation@fahamni.dz',
  },
  {
    package: 'minimatch',
    ghsaId: 'GHSA-g3hv-75wg-m249',
    maxSeverity: 'moderate',
    introducedBy: 'c8@12.0.0 > test-exclude > glob > minimatch@10.2.6',
    justification:
      'Dev/test-only V8 coverage runner (c8) matching static local test globs; never exposed to untrusted user input or production runtime.',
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
  }
): DependencyAuditEvaluationResult {
  const exceptions = options?.exceptions ?? DOCUMENTED_AUDIT_EXCEPTIONS;
  const now = options?.now ?? new Date();
  const nowDateKey = now.toISOString().slice(0, 10);
  const failOnModerate = options?.failOnUnapprovedModerate ?? false;

  const countsBySeverity: Record<AdvisorySeverity, number> = {
    low: 0,
    moderate: 0,
    high: 0,
    critical: 0,
  };
  const blockedAdvisories: EvaluatedAdvisoryItem[] = [];
  const exemptedAdvisories: EvaluatedAdvisoryItem[] = [];
  const informationalAdvisories: EvaluatedAdvisoryItem[] = [];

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
        if (!matchedException.justification || matchedException.justification.trim().length < 20) {
          blockedAdvisories.push({
            package: pkgName,
            ghsaId,
            severity,
            title: adv.title,
            vulnerableVersions: adv.vulnerable_versions,
            url: adv.url,
            disposition: 'BLOCKED_UNAPPROVED',
            reason: `Exception for ${pkgName} (${ghsaId}) is missing a detailed justification.`,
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
          reason: `Reviewed exception valid until ${matchedException.reviewByDate}: ${matchedException.justification}`,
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

  return {
    ok: blockedAdvisories.length === 0,
    totalAdvisories,
    countsBySeverity,
    blockedAdvisories,
    exemptedAdvisories,
    informationalAdvisories,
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
  const evaluation = evaluateDependencyAuditReport(rawReport);

  console.log(
    JSON.stringify({
      event: evaluation.ok ? 'dependency_audit_gate_passed' : 'dependency_audit_gate_failed',
      totalAdvisories: evaluation.totalAdvisories,
      countsBySeverity: evaluation.countsBySeverity,
      blockedCount: evaluation.blockedAdvisories.length,
      exemptedCount: evaluation.exemptedAdvisories.length,
      exemptedAdvisories: evaluation.exemptedAdvisories.map((item) => ({
        package: item.package,
        ghsaId: item.ghsaId,
        severity: item.severity,
        reason: item.reason,
      })),
      blockedAdvisories: evaluation.blockedAdvisories,
    })
  );

  if (!evaluation.ok) {
    process.exit(1);
  }
}
