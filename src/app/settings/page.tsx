'use client';

import AppShell from '@/components/ui/AppShell';
import PageHeader from '@/components/ui/PageHeader';
import { cn } from '@/lib/cn';
import { SHELL } from '@/lib/layout';
import { EndpointsSection, LlmSection, RolesSection, useSettingsData } from '@/components/settings/SettingsSections';

export default function SettingsPage() {
  const { endpoints, servers, models, roles, saveEndpoints, saveServers, saveModels, saveRoles } = useSettingsData();

  return (
    <AppShell section="settings">
      <div className={cn(SHELL, 'px-8 py-7')}>
        <PageHeader title="Settings" />
        <div className="flex flex-col gap-5">
          <EndpointsSection list={endpoints} setList={saveEndpoints} />
          <LlmSection servers={servers} setServers={saveServers} models={models} setModels={saveModels} />
          <RolesSection roles={roles} setRoles={saveRoles} />
        </div>
      </div>
    </AppShell>
  );
}
