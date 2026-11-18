// Why WebGPU can't be used here, if it can't: works in the page or a worker.

/** A reason WebGPU is unavailable before asking for an adapter, or null. */
export function webgpuBlocked(scope: { isSecureContext?: boolean; navigator?: Navigator } = globalThis): string | null {
  if (scope.isSecureContext === false) {
    return "WebGPU needs a secure page (HTTPS, or localhost); this one is plain HTTP";
  }
  if (!scope.navigator || !("gpu" in scope.navigator)) return "This browser has no WebGPU";
  return null;
}
