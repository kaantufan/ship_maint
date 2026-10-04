import type { ProductionMobileRuntime } from './composition';

type Runtime = Pick<ProductionMobileRuntime, 'start' | 'suspendProviderAttachment'>;
type Scope = {
  active: object | null;
  closeFlight: Promise<void>;
  closeFailed: boolean;
  retryClose: (() => Promise<void>) | null;
  owners: Map<string, RuntimeProviderOwner>;
};
export type RuntimeProviderLease = Readonly<{
  ready: Promise<void>;
  isCurrent(): boolean;
  detach(): void;
}>;

const scopes = new WeakMap<object, Scope>();

export class RuntimeProviderOwner {
  private startFlight: Promise<void> | null = null;
  private startFailed = false;

  constructor(readonly runtime: ProductionMobileRuntime, private readonly scope: Scope) {}

  startOnce(): Promise<void> {
    if (!this.startFlight) {
      try { this.startFlight = this.runtime.start(); } catch (error) { this.startFlight = Promise.reject(error); }
      void this.startFlight.catch(() => { this.startFailed = true; });
    }
    return this.startFlight;
  }

  /** Only an explicit local recovery action may replay a rejected startup. */
  retryStart(): Promise<void> {
    if (this.startFailed) {
      this.startFlight = null;
      this.startFailed = false;
    }
    return this.startOnce();
  }

  attach(): RuntimeProviderLease {
    const scope = this.scope;
    if (scope.active) throw new Error('MOBILE_RUNTIME_PROVIDER_ALREADY_ATTACHED');
    const token = {};
    scope.active = token;
    let entered = false;
    const close = (runtime: Runtime) => {
      const retry = () => runtime.suspendProviderAttachment();
      scope.retryClose = retry;
      // suspend starts its foreground/write fence synchronously.
      let flight: Promise<void>;
      try { flight = retry(); } catch (error) { flight = Promise.reject(error); }
      scope.closeFlight = flight;
      scope.closeFailed = false;
      void flight.catch(() => {
        if (scope.closeFlight === flight) scope.closeFailed = true;
      });
    };
    if (scope.closeFailed && scope.retryClose) {
      const retry = scope.retryClose;
      close({ start: async () => undefined, suspendProviderAttachment: retry });
    }
    const ready = scope.closeFlight.then(() => {
      if (scope.active !== token) throw new Error('MOBILE_RUNTIME_PROVIDER_ATTACHMENT_STALE');
      entered = true;
    });
    // A detached pending attachment has no UI consumer, but still must settle safely.
    void ready.catch(() => undefined);
    return Object.freeze({
      ready,
      isCurrent: () => scope.active === token,
      detach: () => {
        if (scope.active !== token) return;
        scope.active = null;
        if (entered) close(this.runtime);
      },
    });
  }
}

/** Storage identity and immutable construction inputs are the cache boundary, not account data. */
export function getRuntimeProviderOwner(
  physicalStore: object,
  configuration: string,
  create: () => ProductionMobileRuntime,
): RuntimeProviderOwner {
  let scope = scopes.get(physicalStore);
  if (!scope) {
    scope = { active: null, closeFlight: Promise.resolve(), closeFailed: false, retryClose: null, owners: new Map() };
    scopes.set(physicalStore, scope);
  }
  let owner = scope.owners.get(configuration);
  if (!owner) {
    owner = new RuntimeProviderOwner(create(), scope);
    scope.owners.set(configuration, owner);
  }
  return owner;
}
