import type { ServiceCandidate } from "@/lib/domain/types";

/** Parsed `/etc/os-release` values used for server metadata. */
export interface OsRelease {
  name: string | null;
  version: string | null;
}

/** One entry of `docker compose ls --all --format json`. */
export interface ComposeProjectInfo {
  name: string;
  status: string;
  configFiles: string[];
}

/** One service in `docker compose config --format json`. */
export interface ComposeServiceInfo {
  name: string;
  image: string | null;
  build: boolean;
}

/** Parsed `docker compose config --format json` output. */
export interface ComposeConfigInfo {
  name: string | null;
  services: ComposeServiceInfo[];
}

/** One row of `docker ps -a --format '{{json .}}'`. */
export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  labels: Record<string, string>;
  composeProject: string | null;
  composeService: string | null;
}

/**
 * A systemd unit. `list-units` fills the load/active/sub/description fields,
 * while `show` fills the path/exec fields; callers merge them by `unit`.
 */
export interface SystemdUnitInfo {
  unit: string;
  load: string | null;
  active: string | null;
  sub: string | null;
  description: string | null;
  fragmentPath: string | null;
  workingDirectory: string | null;
  execStart: string | null;
}

/** Git repository metadata discovered from `rev-parse`/`remote` commands. */
export interface GitRepoInfo {
  path: string;
  branch: string | null;
  remote: string | null;
  head: string | null;
  upstream: string | null;
}

/** Parsed `git status --porcelain=v1 --branch` output. */
export interface GitStatusInfo {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  dirty: boolean;
  entries: string[];
}

/** One row of `git log --format='%h%x09%s'`. */
export interface GitCommitInfo {
  hash: string;
  subject: string;
}

/** One `Inst ...` line of an `apt-get -s` simulation. */
export interface PackageUpdateInfo {
  package: string;
  currentVersion: string | null;
  newVersion: string;
  isSecurity: boolean;
}

/** Digest selected from `docker manifest inspect` for one architecture. */
export interface DockerManifestInfo {
  digest: string;
  /** Content (config) digest of the selected platform manifest, if present. */
  configDigest: string | null;
  architecture: string | null;
  os: string | null;
}

/** Minimal read-only filesystem view of a remote host used by inference. */
export interface FileProbe {
  exists(path: string): Promise<boolean>;
  read(path: string, maxBytes?: number): Promise<string>;
}

export type RestartTargetKind = "systemd" | "compose" | "custom";

/**
 * Describes how a discovered git repository should be restarted. String
 * shorthands are accepted for targets whose details cannot be inferred.
 * Compose details are optional so callers that omit them fall back to the
 * compose file found inside the repository.
 */
export type RestartTarget =
  | RestartTargetKind
  | {
      kind: "systemd";
      /** Unit name; required to generate a restart command. */
      unit?: string;
      /** When false/omitted the command is prefixed with `sudo -n`. */
      isRoot?: boolean;
    }
  | {
      kind: "compose";
      projectName?: string;
      configFiles?: string[];
      workdir?: string;
    }
  | {
      kind: "custom";
      /** Full user-provided restart command. */
      command?: string | null;
    };

/** Host-level facts collected during a scan and persisted on the server row. */
export interface ScanEnvironment {
  os: OsRelease | null;
  dockerVersion: string | null;
  composeVersion: string | null;
  systemdAvailable: boolean;
  aptAvailable: boolean;
}

/** Whether each discovery step completed successfully during a scan. */
export interface ScanSteps {
  compose: boolean;
  containers: boolean;
  systemd: boolean;
  git: boolean;
}

/** Result of scanning one server. Filled in by the discovery orchestration. */
export interface ScanResult {
  candidates: ServiceCandidate[];
  warnings: string[];
  environment: ScanEnvironment;
  /**
   * Structured step status. Steps that failed or were not attempted are
   * `false`, so persistence can avoid marking their services as missing.
   * Optional for callers that construct a result without running a scan.
   */
  steps?: ScanSteps;
}
