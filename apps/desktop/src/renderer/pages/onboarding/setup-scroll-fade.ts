import { useLayoutEffect, useRef } from 'react';

export function useSetupScrollFade() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let frame = 0;
    const update = () => {
      const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
      const offset = Math.min(maxScroll, Math.max(0, element.scrollTop));
      element.toggleAttribute('data-fade-top', element.clientHeight > 0 && offset > 1);
      element.toggleAttribute(
        'data-fade-bottom',
        element.clientHeight > 0 && maxScroll - offset > 1,
      );
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    const resize = new ResizeObserver(schedule);
    const observeContent = () => {
      resize.disconnect();
      resize.observe(element);
      for (const child of element.children) resize.observe(child);
      schedule();
    };
    const mutation = new MutationObserver(observeContent);
    mutation.observe(element, { childList: true });
    element.addEventListener('scroll', schedule, { passive: true });
    observeContent();
    update();
    return () => {
      element.removeEventListener('scroll', schedule);
      resize.disconnect();
      mutation.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return ref;
}
