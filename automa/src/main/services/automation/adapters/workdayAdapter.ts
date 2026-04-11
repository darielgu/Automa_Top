import { applyToAtsPortalJob } from './legacyPortalAdapters';
import type { AutomationApplyContext, PortalAutomationAdapter } from './shared/adapterContract';

export const workdayAdapter: PortalAutomationAdapter = {
  platform: 'workday',
  apply: async (context: AutomationApplyContext) =>
    applyToAtsPortalJob({
      ...context,
      job: {
        ...context.job,
        platform: 'workday'
      }
    })
};
