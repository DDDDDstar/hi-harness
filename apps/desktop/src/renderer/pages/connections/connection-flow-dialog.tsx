import type { ComponentProps } from 'react';
import { Drawer, SettingsDetailContext } from '../../ui/components.js';
import './connection-flow-dialog.css';

export function usesConnectionFlowDialog(pluginId: string) {
  return pluginId === 'feishu' || pluginId === 'dingtalk';
}

export function ConnectionFlowDialog({ className = '', ...props }: ComponentProps<typeof Drawer>) {
  return (
    <SettingsDetailContext.Provider value={null}>
      <Drawer {...props} className={`connection-flow-dialog ${className}`} placement="center" />
    </SettingsDetailContext.Provider>
  );
}
