/** Platform-neutral contracts shared by HttpRunner Harness plugins and native hosts. */

export type DesktopPlatform = "windows" | "darwin";
export type CapabilityRisk = "read" | "write" | "control" | "sensitive";

export interface CapabilityDescriptor {
  id: string;
  title: string;
  description: string;
  risk: CapabilityRisk;
  requiresApproval: boolean;
}

export interface ToolInvocation<TInput = unknown> {
  invocationId: string;
  capabilityId: string;
  input: TInput;
  requestedBy: "agent" | "user" | "system";
}

export interface ToolResult<TOutput = unknown> {
  invocationId: string;
  status: "succeeded" | "failed" | "cancelled";
  output?: TOutput;
  error?: { code: string; message: string; retryable: boolean };
  startedAt: string;
  finishedAt: string;
}

export interface PermissionDecision {
  allowed: boolean;
  reason: string;
  approvalRequired: boolean;
}

export interface DesktopRuntime {
  readonly platform: DesktopPlatform;
  listCapabilities(): Promise<CapabilityDescriptor[]>;
  checkPermission(
    capabilityId: string,
    invocation: ToolInvocation,
  ): Promise<PermissionDecision>;
}
