import { PlannedModulePage, plannedModuleMetadata } from "@/components/crm/roadmap/PlannedModulePage";

export const generateMetadata = () => plannedModuleMetadata("sales-management");

export default function Page() {
  return <PlannedModulePage id="sales-management" />;
}
