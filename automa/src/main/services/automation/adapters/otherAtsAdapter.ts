import { applyToAtsPortalJob } from './legacyPortalAdapters';
import type { AutomationApplyContext, PortalAutomationAdapter } from './shared/adapterContract';

export const otherAtsAdapter: PortalAutomationAdapter = {
  platform: 'other',
  apply: async (context: AutomationApplyContext) => applyToAtsPortalJob(context)
};
