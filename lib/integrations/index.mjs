import { codexIntegration } from './codex.mjs';

export const integrationDrivers = [codexIntegration];

export function detectIntegrations(args = {}) {
  const requested = typeof args.agents === 'string' ? new Set(args.agents.split(',').filter(Boolean)) : null;
  const detected = integrationDrivers.filter(driver => requested ? requested.has(driver.id) : driver.detect(args).detected);
  if (!detected.length) throw new Error('No supported Agent integrations were detected');
  return detected;
}
