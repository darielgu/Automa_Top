import { applyToAtsPortalJob } from './legacyPortalAdapters';
import type { AutomationApplyContext, PortalAutomationAdapter } from './shared/adapterContract';

export const greenhouseAdapter: PortalAutomationAdapter = {
  platform: 'greenhouse',
  apply: async (context: AutomationApplyContext) =>
    applyToAtsPortalJob({
      ...context,
      job: {
        ...context.job,
        platform: 'greenhouse'
      }
    })
};
