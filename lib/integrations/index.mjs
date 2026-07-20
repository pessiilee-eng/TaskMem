import { codexIntegration } from './codex.mjs';
import { claudeCodeIntegration } from './claude-code.mjs';
import { hermesIntegration } from './hermes.mjs';

export const integrationDrivers = Object.freeze([codexIntegration, claudeCodeIntegration, hermesIntegration]);

function explicitAgentIds(value) {
  if (typeof value !== 'string') return null;
  const ids = value.split(',').map(id => id.trim()).filter(Boolean);
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Agent override must list unique supported integrations');
  return ids;
}

export function detectIntegrations(args = {}) {
  const requested = explicitAgentIds(args.agents);
  if (requested) {
    const known = new Set(integrationDrivers.map(driver => driver.id));
    if (requested.some(id => !known.has(id))) throw new Error('Agent override contains an unsupported integration');
    return integrationDrivers.filter(driver => requested.includes(driver.id));
  }
  const detected = integrationDrivers.filter(driver => driver.detect(args).detected);
  if (!detected.length) throw new Error('No supported Agent integrations were detected');
  return detected;
}
