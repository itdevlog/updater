import type { ComposeConfig } from "@/lib/domain/service-config";
import type { ServiceCandidate, ServiceType } from "@/lib/domain/types";

export interface OsReleaseInfo {
  name: string;
  version: string;
}

export interface ComposeProjectInfo {
  name: string;
  status: string;
  configFiles: string[];
  workdir: string;
}

export interface ComposeServiceInfo {
  name: string;
  image: string | null;
  build: boolean;
}

export interface ComposeConfigInfo {
  name: string | null;
  services: ComposeServiceInfo[];
  buildServices: string[];
  images: string[];
}

export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  composeProject: string | null;
}

export interface SystemdUnitInfo {
  unit: string;
  load: string;
  active: string;
  sub: string;
  description: string;
}

export interface SystemdUnitDetails {
  id: string | null;
  workingDirectory: string | null;
  activeState: string | null;
  subState: string | null;
  execMainStartTimestamp: string | null;
  fragmentPath: string | null;
  /** Absolute executable from `ExecStart`, or null when it cannot be parsed. */
  execStart: string | null;
  /** Configured service user; empty means the systemd default (root). */
  user: string | null;
}

export interface GitStatusInfo {
  branch: string | null;
  dirty: boolean;
}

export interface GitAheadBehind {
  ahead: number;
  behind: number;
}

export interface GitCommitInfo {
  hash: string;
  subject: string;
  date: string | null;
}

export interface GitRepoInfo extends GitStatusInfo {
  repoPath: string;
  remote: string | null;
  head: string | null;
}

export interface PackageUpdateInfo {
  package: string;
  currentVersion: string;
  newVersion: string;
  isSecurity: boolean;
}

export type ScanCoverageStatus = "complete" | "partial" | "failed";

export interface ScanCoverage {
  status: ScanCoverageStatus;
  roots?: string[];
}

export interface EnvironmentInfo {
  osName: string | null;
  osVersion: string | null;
  dockerVersion: string | null;
  composeVersion: string | null;
  systemdAvailable: boolean;
  aptAvailable: boolean;
}

export interface ScanResult {
  candidates: ServiceCandidate[];
  coverage: Partial<Record<ServiceType, ScanCoverage>>;
  warnings: string[];
  /** Only authoritative fields are present; omitted fields must be preserved. */
  environment?: Partial<EnvironmentInfo>;
}

export interface FileProbe {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
}

export type RestartTarget =
  | { kind: "systemd"; unit: string; isRoot?: boolean }
  | { kind: "compose"; config: ComposeConfig }
  | { kind: "custom"; command: string };
