import * as Linking from 'expo-linking';
import * as Notifications from 'expo-notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { MobilePushPayload } from '@neryth/shared/mobile';

import { useMobileRuntime } from '@/runtime/context';
import { fieldAuthorizationFingerprint } from '@/field/projectionCache';
import { fieldProjectionScope } from '@/runtime/fieldOperations';
import { useDeliveryStore } from '@/store/deliveryStore';
import { useNavigationStore } from '@/store/navigationStore';
import { DeliveryNotice } from '@/components/DeliveryNotice';
import { parseDevelopmentE2ePushControl } from '@/e2e/developmentE2e';
import {
  addDirectPushListeners,
  addDirectPushTokenRegistrationListener,
  dispatchDirectPushPayload,
  registerDirectPushIfAlreadyGranted,
} from './notifications';
import { createLiveRefreshScheduler } from './liveRefresh';
import { MobileRealtimeClient } from './realtime';
import {
  navigationTargetFromPush,
  parseNativeDeepLinkAttempt,
  type AuthorizedNavigationTarget,
} from './deepLinks';

const HANDLED_EVENT_LIMIT = 500;
// A provider runtime outlives account/logout gate remounts. Never replay its launch URL.
const initialUrlConsumed = new WeakSet<object>();
const PENDING_LINK_TTL_MS = 5 * 60 * 1_000;
type PendingNativeLink = {
  target: AuthorizedNavigationTarget;
  expiresAt: number;
  principal: string | null;
  facility: string | null;
  fromPush: boolean;
  awaitingInvalidation: boolean;
};

export function DeliveryBridge() {
  const { runtime, snapshot } = useMobileRuntime();
  const router = useRouter();
  const queryClient = useQueryClient();
  const realtime = useRef<MobileRealtimeClient | null>(null);
  const liveRefresh = useRef<ReturnType<typeof createLiveRefreshScheduler> | null>(null);
  const handledEvents = useRef(new Set<string>());
  const pendingNativeLink = useRef<PendingNativeLink | null>(null);
  const navigationEpoch = useRef(0);
  const pushAccessEpoch = useRef(0);
  const queryScope = useRef<string | null | undefined>(undefined);
  const queryPartition = useRef<readonly unknown[] | null | undefined>(undefined);
  const currentFieldScope = fieldProjectionScope(runtime.field.context());
  const currentQueryScope = currentFieldScope ? fieldAuthorizationFingerprint(currentFieldScope) : null;
  const currentQueryPartition = useMemo(() => {
    if (!currentQueryScope) return null;
    const scope = JSON.parse(currentQueryScope) as Record<string, unknown>;
    return [
      scope.companyId,
      scope.principalId,
      scope.facilityId,
      scope.authzVersion,
      scope.authorizationRevision,
      scope.deviceId,
      scope.role,
      scope.capabilityFingerprint,
    ];
  }, [currentQueryScope]);
  const unsafeQueryPhase = [
    'STARTING', 'SIGNED_OUT', 'AUTHENTICATING', 'LOCKED', 'LOCKED_OFFLINE',
    'UNLOCKING', 'OFFLINE_NO_CACHE', 'FACILITY_SELECTION_REQUIRED', 'ACCESS_DISABLED',
    'STALE_AUTHORIZATION', 'ERROR',
  ]
    .includes(snapshot.phase);
  const facilitySelectionReady = snapshot.facilitySelection.status === 'SELECTED';
  const deliveryContext = runtime.field.context();
  const pushRegistrationEnabled = snapshot.online
    && snapshot.phase === 'READY'
    && facilitySelectionReady
    && Boolean(deliveryContext.principal)
    && Boolean(deliveryContext.facility)
    && Boolean(deliveryContext.deviceId)
    && deliveryContext.killSwitches?.mobileAccessDisabled === false
    && deliveryContext.killSwitches?.fieldOperationsDisabled === false
    && deliveryContext.killSwitches?.pushRegistrationDisabled === false
    && deliveryContext.killSwitches?.pushDeliveryDisabled === false;

  // A record change (realtime or foreground push) re-runs the sync flight so web-assigned work appears without
  // a pull. The flight fences write authority and briefly turns the runner read-only (a mid-edit write would be
  // rejected), so it waits while a work item is open and runs once when it closes.
  useEffect(() => {
    const scheduler = createLiveRefreshScheduler({
      canRun: () => !useNavigationStore.getState().workOpen,
      run: async () => {
        // resumeOnline joins a running flight, which may predate the change: follow it with a fresh one.
        const joinsRunningFlight = runtime.getSnapshot().onlineSyncState === 'RUNNING';
        await runtime.resumeOnline();
        if (joinsRunningFlight) await runtime.resumeOnline();
      },
    });
    liveRefresh.current = scheduler;
    const unsubscribe = useNavigationStore.subscribe((state, previous) => {
      if (previous.workOpen && !state.workOpen) scheduler.recheck();
    });
    return () => {
      unsubscribe();
      scheduler.dispose();
      if (liveRefresh.current === scheduler) liveRefresh.current = null;
    };
  }, [runtime]);

  useLayoutEffect(() => runtime.registerQueryScopeCleaner(async () => {
    navigationEpoch.current += 1;
    await queryClient.cancelQueries({ queryKey: ['mobile-field'] });
    queryClient.removeQueries({ queryKey: ['mobile-field'] });
    useDeliveryStore.getState().reset();
  }), [queryClient, runtime]);

  useLayoutEffect(() => {
    const changed = queryScope.current !== undefined && queryScope.current !== currentQueryScope;
    if (currentQueryScope === null || changed || unsafeQueryPhase) {
      navigationEpoch.current += 1;
      const retiredPartition = queryPartition.current;
      const filter = changed && retiredPartition
        ? { predicate: (query: { queryKey: readonly unknown[] }) => retiredPartition.every(
          (dimension, index) => query.queryKey[index + 2] === dimension,
        ) }
        : { queryKey: ['mobile-field'] };
      useDeliveryStore.getState().reset();
      void (async () => {
        await queryClient.cancelQueries(filter);
        queryClient.removeQueries(filter);
      })();
    }
    queryScope.current = currentQueryScope;
    queryPartition.current = currentQueryPartition;
  }, [currentQueryPartition, currentQueryScope, queryClient, unsafeQueryPhase]);

  const hasAuthoritativeNavigationScope = useCallback(() => {
    const current = runtime.getSnapshot();
    const context = runtime.field.context();
    return current.online
      && current.phase === 'READY'
      && current.facilitySelection.status === 'SELECTED'
      && Boolean(context.principal)
      && Boolean(context.facility)
      && context.killSwitches?.mobileAccessDisabled !== true
      && context.killSwitches?.fieldOperationsDisabled !== true;
  }, [runtime]);

  const hasPushDeliveryAccess = useCallback(() => {
    const switches = runtime.field.context().killSwitches;
    return switches?.mobileAccessDisabled === false
      && switches?.fieldOperationsDisabled === false
      && switches?.pushDeliveryDisabled === false;
  }, [runtime]);

  const navigationScope = useCallback(() => {
    const current = runtime.getSnapshot();
    const context = runtime.field.context();
    const scope = fieldProjectionScope(context);
    return JSON.stringify([
      current.principal?.companyId, current.principal?.principalId,
      current.principal?.authzVersion, current.principal?.role,
      current.activeFacility?.id, current.facilitySelection,
      context.deviceId, scope ? fieldAuthorizationFingerprint(scope) : null,
      context.accountAccessMode, context.accountAccessRevision, context.writeAuthority,
    ]);
  }, [runtime]);

  const authorizeAndNavigate = useCallback(async (target: AuthorizedNavigationTarget, fromPush = false) => {
    if (!hasAuthoritativeNavigationScope()) {
      useDeliveryStore.getState().showNotice('MOBILE_DEEP_LINK_OFFLINE');
      return;
    }
    if (fromPush && !hasPushDeliveryAccess()) {
      useDeliveryStore.getState().setPush('disabled');
      return;
    }
    const epoch = navigationEpoch.current;
    const capturedPushAccessEpoch = pushAccessEpoch.current;
    const capturedScope = navigationScope();
    try {
      await runtime.field.authorizeDeepLink(target);
      if (navigationEpoch.current !== epoch
        || (fromPush && pushAccessEpoch.current !== capturedPushAccessEpoch)) return;
      if (!hasAuthoritativeNavigationScope() || navigationScope() !== capturedScope
        || (fromPush && !hasPushDeliveryAccess())) throw new Error('MOBILE_DELIVERY_SCOPE_STALE');
      if (target.target === 'INBOX') router.push('/(tabs)/inbox');
      else if (target.target === 'ASSET') router.push({ pathname: '/(tabs)/assets/[recordId]', params: { recordId: target.recordId! } });
      else if (target.target === 'WORK_ORDER') router.push({ pathname: '/(tabs)/(home)/work-order/[recordId]', params: { recordId: target.recordId! } });
      else if (target.target === 'REQUEST') router.push({ pathname: '/(tabs)/(home)/request/[recordId]', params: { recordId: target.recordId! } });
      else throw new Error('MOBILE_DEEP_LINK_TARGET_UNKNOWN');
    } catch {
      if (navigationEpoch.current !== epoch
        || (fromPush && pushAccessEpoch.current !== capturedPushAccessEpoch)) return;
      useDeliveryStore.getState().setRealtime('needsAction', 'MOBILE_DEEP_LINK_AUTHORIZATION_REQUIRED');
      useDeliveryStore.getState().showNotice('MOBILE_DEEP_LINK_DENIED');
    }
  }, [hasAuthoritativeNavigationScope, hasPushDeliveryAccess, navigationScope, router, runtime]);

  const nativeLinkIdentity = useCallback(() => {
    const current = runtime.getSnapshot();
    return {
      principal: current.principal
        ? JSON.stringify([current.principal.companyId, current.principal.principalId]) : null,
      facility: current.activeFacility?.id ?? null,
    };
  }, [runtime]);

  const reconcilePendingNativeLink = useCallback(() => {
    const pending = pendingNativeLink.current;
    if (!pending) return null;
    const current = runtime.getSnapshot();
    const identity = nativeLinkIdentity();
    if (pending.fromPush && !hasPushDeliveryAccess()) {
      pendingNativeLink.current = null;
      useDeliveryStore.getState().setPush('disabled');
      return null;
    }
    if (Date.now() >= pending.expiresAt || current.logout
      || ['ACCESS_DISABLED', 'STALE_AUTHORIZATION', 'ERROR', 'ACCOUNT_ACTION_REQUIRED', 'PRIVACY_STATUS_ONLY'].includes(current.phase)
      || (pending.principal !== null && pending.principal !== identity.principal)
      || (pending.facility !== null && pending.facility !== identity.facility)) {
      pendingNativeLink.current = null;
      useDeliveryStore.getState().showNotice('MOBILE_DEEP_LINK_DENIED');
      return null;
    }
    pending.principal ??= identity.principal;
    pending.facility ??= identity.facility;
    return pending;
  }, [hasPushDeliveryAccess, nativeLinkIdentity, runtime]);

  const openPendingNativeLink = useCallback(() => {
    const pending = reconcilePendingNativeLink();
    if (!pending || pending.awaitingInvalidation || !hasAuthoritativeNavigationScope()) return;
    pendingNativeLink.current = null;
    void authorizeAndNavigate(pending.target, pending.fromPush);
  }, [authorizeAndNavigate, hasAuthoritativeNavigationScope, reconcilePendingNativeLink]);

  useLayoutEffect(() => {
    let previousScope = navigationScope();
    let previousReady = hasAuthoritativeNavigationScope();
    let previousPushAccess = hasPushDeliveryAccess();
    return runtime.subscribe(() => {
      const scope = navigationScope();
      const ready = hasAuthoritativeNavigationScope();
      const pushAccess = hasPushDeliveryAccess();
      if (pushAccess !== previousPushAccess) pushAccessEpoch.current += 1;
      previousPushAccess = pushAccess;
      if (scope !== previousScope || ready !== previousReady) navigationEpoch.current += 1;
      previousScope = scope;
      previousReady = ready;
      reconcilePendingNativeLink();
    });
  }, [hasAuthoritativeNavigationScope, hasPushDeliveryAccess, navigationScope, reconcilePendingNativeLink, runtime]);

  useEffect(() => { openPendingNativeLink(); }, [openPendingNativeLink, snapshot]);
  useEffect(() => () => {
    navigationEpoch.current += 1;
    pendingNativeLink.current = null;
  }, []);

  const reservePendingNativeLink = useCallback((target: AuthorizedNavigationTarget, fromPush = false) => {
    navigationEpoch.current += 1;
    pendingNativeLink.current = null;
    if (!runtime.getSnapshot().online) {
      useDeliveryStore.getState().showNotice('MOBILE_DEEP_LINK_OFFLINE');
      return null;
    }
    const pending: PendingNativeLink = {
      target, expiresAt: Date.now() + PENDING_LINK_TTL_MS, ...nativeLinkIdentity(),
      fromPush, awaitingInvalidation: fromPush,
    };
    pendingNativeLink.current = pending;
    return pending;
  }, [nativeLinkIdentity, runtime]);

  // `tapped`: the user tapped the notification. A payload that merely arrives (realtime, or a push received while
  // the app is open) refreshes the data but never opens a record: it would pull a technician out of their task.
  const onPayload = useCallback(async (payload: MobilePushPayload, tapped = false) => {
    // A tap is its own user action: it must work even if the same event already arrived by realtime.
    const handledKey = tapped ? `tap:${payload.eventId}` : payload.eventId;
    if (handledEvents.current.has(handledKey)) return;
    handledEvents.current.add(handledKey);
    if (handledEvents.current.size > HANDLED_EVENT_LIMIT) {
      const oldest = handledEvents.current.values().next().value as string | undefined;
      if (oldest) handledEvents.current.delete(oldest);
    }
    useDeliveryStore.getState().recordEvent(new Date().toISOString());
    if (payload.eventType !== 'RECORD_CHANGED') {
      try {
        await runtime.handleAuthorityEvent(payload.eventType);
      } catch {
        useDeliveryStore.getState().setRealtime('needsAction', 'MOBILE_AUTHORIZATION_REFRESH_REQUIRED');
      }
      if (runtime.getSnapshot().writeAuthority !== 'FULL') {
        useDeliveryStore.getState().setRealtime('needsAction', 'MOBILE_AUTHORIZATION_REFRESH_REQUIRED');
      }
      return;
    }
    if (runtime.getSnapshot().facilitySelection.status !== 'SELECTED') return;
    const current = runtime.field.context();
    if (current.killSwitches?.mobileAccessDisabled !== false
      || current.killSwitches?.fieldOperationsDisabled !== false) {
      return;
    }
    // Offline or backgrounded, the reconnect or resume flight covers it (resumeOnline would no-op anyway).
    if (runtime.getSnapshot().online) liveRefresh.current?.request();
    const target = navigationTargetFromPush(payload);
    if (tapped && target) {
      // Reserve arrival order before invalidation so a later link cannot be overwritten.
      const pending = reservePendingNativeLink(target, true);
      if (!pending) return;
      try {
        await queryClient.invalidateQueries({ queryKey: ['mobile-field'] });
      } catch (error) {
        if (pendingNativeLink.current === pending) pendingNativeLink.current = null;
        throw error;
      }
      if (pendingNativeLink.current === pending) {
        pending.awaitingInvalidation = false;
        openPendingNativeLink();
      }
      return;
    }
    await queryClient.invalidateQueries({ queryKey: ['mobile-field'] });
  }, [openPendingNativeLink, queryClient, reservePendingNativeLink, runtime]);

  // Direct callers (cold-start last response, development control) are user-initiated opens; the
  // foreground listener passes tapped = false.
  const onDirectPushPayload = useCallback(async (payload: MobilePushPayload, tapped = true) => {
    if (payload.eventType !== 'RECORD_CHANGED') {
      await onPayload(payload);
      return;
    }
    const switches = runtime.field.context().killSwitches;
    if (switches?.mobileAccessDisabled !== false
      || switches?.fieldOperationsDisabled !== false
      || switches?.pushDeliveryDisabled !== false) {
      useDeliveryStore.getState().setPush('disabled');
      return;
    }
    await onPayload(payload, tapped);
  }, [onPayload, runtime]);

  const handleNativeUrl = useCallback((value: string) => {
    const control = parseDevelopmentE2ePushControl(value);
    if (control) {
      void dispatchDirectPushPayload(control.payload, onDirectPushPayload);
      return;
    }
    const attempt = parseNativeDeepLinkAttempt(value);
    if (!attempt.ok) {
      if (attempt.code === 'MOBILE_DEEP_LINK_INVALID') {
        useDeliveryStore.getState().showNotice('MOBILE_DEEP_LINK_INVALID');
      }
      return;
    }
    reservePendingNativeLink(attempt.target);
    openPendingNativeLink();
  }, [onDirectPushPayload, openPendingNativeLink, reservePendingNativeLink]);

  const onRealtimePayload = useCallback(async (payload: MobilePushPayload) => {
    if (payload.eventType !== 'RECORD_CHANGED') {
      await onPayload(payload);
      return;
    }
    const switches = runtime.field.context().killSwitches;
    if (switches?.mobileAccessDisabled !== false
      || switches?.fieldOperationsDisabled !== false
      || switches?.realtimeDisabled !== false) {
      useDeliveryStore.getState().setRealtime('disabled');
      return;
    }
    await onPayload(payload);
  }, [onPayload, runtime]);

  useEffect(() => addDirectPushListeners(onDirectPushPayload), [onDirectPushPayload]);

  useEffect(() => {
    if (!pushRegistrationEnabled) {
      useDeliveryStore.getState().setPush('disabled');
      return undefined;
    }
    const removeTokenListener = addDirectPushTokenRegistrationListener(runtime);
    void registerDirectPushIfAlreadyGranted(runtime);
    return removeTokenListener;
  }, [
    deliveryContext.deviceId,
    pushRegistrationEnabled,
    runtime,
    snapshot.activeFacility?.id,
    snapshot.principal?.authzVersion,
    snapshot.principal?.companyId,
    snapshot.principal?.principalId,
  ]);

  useEffect(() => {
    let live = true;
    void Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (!live || !response) return;
        void dispatchDirectPushPayload(response.notification.request.content.data, onDirectPushPayload);
      })
      .catch(() => {
        if (live) useDeliveryStore.getState().setPush('needsAction', 'MOBILE_PUSH_DELIVERY_FAILED');
      });
    void Linking.getInitialURL()
      .then((value) => {
        if (!live || initialUrlConsumed.has(runtime)) return;
        initialUrlConsumed.add(runtime);
        if (value) handleNativeUrl(value);
      })
      .catch(() => {
        if (live) useDeliveryStore.getState().setRealtime('needsAction', 'MOBILE_DEEP_LINK_AUTHORIZATION_REQUIRED');
      });
    const listener = Linking.addEventListener('url', ({ url }) => {
      initialUrlConsumed.add(runtime);
      handleNativeUrl(url);
    });
    return () => { live = false; listener.remove(); };
  }, [handleNativeUrl, onDirectPushPayload, runtime]);

  useEffect(() => {
    const context = runtime.field.context();
    const enabled = snapshot.online
      && snapshot.phase === 'READY'
      && facilitySelectionReady
      && context.killSwitches?.realtimeDisabled === false
      && context.killSwitches?.fieldOperationsDisabled === false
      && Boolean(process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN);
    if (!enabled) {
      realtime.current?.stop();
      realtime.current = null;
      useDeliveryStore.getState().setRealtime('disabled');
      return;
    }
    const client = new MobileRealtimeClient({
      apiOrigin: process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN!,
      accessToken: (force) => runtime.deliveryAccessToken(force),
      subscription: () => {
        const facilityId = runtime.field.context().facility?.id;
        return facilityId ? { facilityId, topic: 'INBOX' } : null;
      },
      onPayload: onRealtimePayload,
      onAuthorityEvent: (eventType) => {
        void runtime.handleAuthorityEvent(eventType).catch(() => {
          useDeliveryStore.getState().setRealtime('needsAction', 'MOBILE_AUTHORIZATION_REFRESH_REQUIRED');
        });
      },
      onStatus: (status, errorCode) => {
        useDeliveryStore.getState().setRealtime(status, errorCode);
      },
    });
    realtime.current = client;
    client.start();
    return () => {
      if (realtime.current === client) realtime.current = null;
      client.stop();
    };
  }, [facilitySelectionReady, onRealtimePayload, runtime, snapshot.activeFacility?.id, snapshot.online, snapshot.phase, snapshot.principal?.authzVersion]);

  return <DeliveryNotice />;
}
