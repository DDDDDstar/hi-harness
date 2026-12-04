import type { ReactNode } from 'react';
import '../pages/onboarding/setup-cli.css';

export function CliCode({ children, inline = false }: { children: ReactNode; inline?: boolean }) {
  return <code className={`cli-code${inline ? ' cli-code--inline' : ''}`}>{children}</code>;
}
