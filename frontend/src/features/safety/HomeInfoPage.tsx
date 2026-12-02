import { ElderLayout } from "@/elder/ElderLayout";
import { useDeviceMe } from "@/elder/useDeviceMe";

import { HomeCard } from "./ContactBlocks";

/** `/app/home-info` (ТЗ 5.2): «Мой адрес» — показать прохожему, позвонить родным, дорога домой. */
export function HomeInfoPage() {
  const me = useDeviceMe().data;
  if (!me) return null;
  return (
    <ElderLayout>
      <HomeCard me={me} page />
    </ElderLayout>
  );
}
