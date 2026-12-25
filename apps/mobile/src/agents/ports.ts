import { Linking } from 'react-native';
import { sensitiveClipboard } from '../security/clipboard';
import type { HandoffPorts } from './handoff';

export interface AgentsPorts extends HandoffPorts {
  /** Copies a draft the person chose to copy; marked sensitive and cleared after 120 s (T-911 R7). */
  readonly copy: (text: string) => Promise<boolean>;
}

export const defaultPorts: AgentsPorts = {
  openUrl: (url) => Linking.openURL(url),
  copy: (text) => sensitiveClipboard().copy(text),
};
