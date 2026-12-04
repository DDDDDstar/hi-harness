import { Toast, type ToastContentValue } from '@heroui/react/toast';
import { I18nProvider } from '@heroui/react/rac';
import { UNSAFE_PortalProvider as PortalProvider } from 'react-aria/PortalProvider';
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useDesktopLanguage } from '../i18n/locale.js';

type Tone = 'default' | 'danger';
type Placement = 'top' | 'bottom';
type Region = {
  host: HTMLElement;
  placement: Placement;
  queue: InstanceType<typeof Toast.Queue>;
  id: number;
  owners: number;
};
let regions: Region[] = [];
let sequence = 0;
const subscribers = new Set<() => void>();
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
function setRegions(next: Region[]) {
  regions = next;
  for (const notify of subscribers) notify();
}
function acquire(host: HTMLElement, placement: Placement) {
  let region = regions.find((item) => item.host === host && item.placement === placement);
  if (!region) {
    region = { host, placement, queue: new Toast.Queue(), id: ++sequence, owners: 0 };
    setRegions([...regions, region]);
  }
  region.owners++;
  return region;
}
function release(region: Region) {
  if (--region.owners === 0) {
    region.queue.destroy();
    setRegions(regions.filter((item) => item !== region));
  }
}
const snapshot = () => regions;
export function DesktopToastLayer() {
  const active = useSyncExternalStore(subscribe, snapshot);
  const locale = useDesktopLanguage();
  return (
    <I18nProvider locale={locale}>
      {active.map(({ host, queue, id, placement }) => (
        <PortalProvider key={id} getContainer={() => host}>
          <Toast.Provider queue={queue} placement={placement} />
        </PortalProvider>
      ))}
    </I18nProvider>
  );
}

type ToastPresentation = {
  indicator?: ToastContentValue['indicator'];
  placement?: Placement | undefined;
};
type FeedbackProps = ToastPresentation & {
  children: ReactNode;
  blocking?: boolean;
  tone?: Tone;
  description?: string | undefined;
  action?: ToastContentValue['actionProps'];
  timeout?: number;
  onDismiss?: () => void;
  id?: string;
  event?: object;
};

export function FeedbackToast({
  children,
  blocking = false,
  tone = 'default',
  description,
  action,
  timeout = 5000,
  onDismiss,
  id,
  indicator,
  placement = 'bottom',
  event,
}: FeedbackProps) {
  const marker = useRef<HTMLSpanElement>(null);
  const entry = useRef<{ region: Region; key: string } | undefined>(undefined);
  const content: ToastContentValue = {
    title: children,
    variant: blocking ? 'danger' : tone,
    indicator,
    description,
    actionProps: action && { variant: 'tertiary', size: 'sm', ...action },
  };
  const latest = useRef({ content, onDismiss });
  useLayoutEffect(() => {
    latest.current = { content, onDismiss };
    if (entry.current) entry.current.region.queue.update(entry.current.key, content);
  }, [children, blocking, tone, description, action, onDismiss, indicator]);
  // An explicit event can update its copy without restarting its lifetime.
  const identity = event ?? (typeof children === 'string' ? children : Boolean(children));
  useLayoutEffect(() => {
    const node = marker.current?.parentElement;
    if (!node || !identity) return;
    const host =
      node.closest<HTMLElement>('dialog, .chat-runtime-toast') ?? node.ownerDocument.body;
    let active = true;
    function sync() {
      const visible = !node!.closest('[hidden], [inert]');
      if (visible && !entry.current) {
        const region = acquire(host, placement);
        const key = region.queue.add(latest.current.content, {
          timeout: blocking ? 0 : timeout,
          onClose: () => {
            if (active && entry.current?.key === key) latest.current.onDismiss?.();
          },
        });
        entry.current = { region, key };
      } else if (!visible) remove();
    }
    function remove() {
      const current = entry.current;
      if (!current) return;
      entry.current = undefined;
      current.region.queue.close(current.key);
      release(current.region);
    }
    sync();
    // Chat tabs remain mounted when hidden; a background tab must not notify the visible one.
    const observer = new MutationObserver(sync);
    for (let el: HTMLElement | null = node; el && el !== host; el = el.parentElement) {
      observer.observe(el, { attributes: true, attributeFilter: ['hidden', 'inert'] });
    }
    return () => {
      active = false;
      observer.disconnect();
      remove();
    };
  }, [identity, blocking, tone, timeout, placement]);
  return (
    <span ref={marker} hidden id={id}>
      {id ? children : null}
    </span>
  );
}

export function useResultToast(
  defaultTone: Tone = 'default',
  timeout = 5000,
  presentation?: ToastPresentation,
) {
  const [receipt, setReceipt] = useState<{ text: string; tone: Tone; id: number }>();
  const nextId = useRef(0);
  const dismissToast = useCallback(() => setReceipt(undefined), []);
  return {
    showToast(text: string, tone = defaultTone) {
      setReceipt({ text, tone, id: ++nextId.current });
    },
    dismissToast,
    toast: receipt && (
      <FeedbackToast key={receipt.id} tone={receipt.tone} timeout={timeout} {...presentation}>
        {receipt.text}
      </FeedbackToast>
    ),
  };
}
