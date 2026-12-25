export type RuntimeHealthStatus = 'healthy' | 'degraded';

export interface RuntimeHealthComponent {
  name: string;
  status: RuntimeHealthStatus;
  updatedAt: number;
  message?: string;
}

const components = new Map<string, RuntimeHealthComponent>();

export function recordRuntimeHealth(
  name: string,
  status: RuntimeHealthStatus,
  message?: string,
): void {
  components.set(name, { name, status, updatedAt: Date.now(), message });
}

export function getRuntimeHealth(name: string): RuntimeHealthComponent | undefined {
  return components.get(name);
}

export function clearRuntimeHealth(): void {
  components.clear();
}
