import type { ReactElement, ReactNode } from 'react';
import { Icon } from '../../ui/components.js';
import { SettingsFormCopy } from './settings-form-row.js';

export function SettingsListRow({
  name,
  logo,
  description,
  status,
  ready,
  current = false,
  hideChevron = false,
  arrowOnHover = false,
  action,
  rowActionLabel,
  onOpen,
}: {
  name: ReactNode;
  logo: string | ReactElement | null;
  description: string;
  status?: ReactNode;
  ready: boolean;
  current?: boolean;
  hideChevron?: boolean;
  arrowOnHover?: boolean;
  action?: ReactNode;
  rowActionLabel?: ReactNode;
  onOpen(): void;
}) {
  const logoContent = typeof logo === 'string' && logo ? <img src={logo} alt="" /> : logo;
  const trailingLabel =
    rowActionLabel === undefined ? (
      <span className={'settings-list-status' + (current ? ' current' : ready ? ' ready' : '')}>
        {status}
      </span>
    ) : (
      <span className="settings-list-action-label">{rowActionLabel}</span>
    );
  return (
    <div className="settings-list-entry" data-arrow-on-hover={arrowOnHover || undefined}>
      <button type="button" className="settings-list-row" aria-haspopup="dialog" onClick={onOpen}>
        {logo !== null && (
          <span className="channel-logo">{logoContent || <Icon name="apps" />}</span>
        )}
        <SettingsFormCopy label={name} description={description} className="settings-list-copy" />
        {!action && trailingLabel}
      </button>
      {action}
      {!hideChevron && <Icon name={arrowOnHover ? 'arrow' : 'chevron'} />}
    </div>
  );
}
