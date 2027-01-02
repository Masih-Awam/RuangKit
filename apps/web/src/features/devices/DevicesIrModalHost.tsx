import React, { Suspense, lazy } from 'react';
import type { CoreNode, Device } from '@ruangkit/contracts';
import { ErrorBoundary } from '../../app/ErrorBoundary.tsx';
import { LazyChunkError, ModalSkeleton } from '../../shared/ui/Skeleton.tsx';

const TuyaIrModal = lazy(() =>
  import('./TuyaIrModal.tsx').then((module) => ({ default: module.TuyaIrModal }))
);
const TuyaCloudIrModal = lazy(() =>
  import('./TuyaCloudIrModal.tsx').then((module) => ({ default: module.TuyaCloudIrModal }))
);

interface DevicesIrModalHostProps {
  device: Device | null;
  token: string | null;
  activeCoreId: string;
  allDevices: readonly Device[];
  cores: readonly CoreNode[];
  onClose: () => void;
}

export const DevicesIrModalHost: React.FC<DevicesIrModalHostProps> = ({
  device,
  token,
  activeCoreId,
  allDevices,
  cores,
  onClose,
}) => {
  if (!device) return null;
  const isCloud = device.protocol === 'tuya_cloud' || device.tuyaMode === 'cloud';
  const coreId = device.tuyaCanonicalCoreId || device.coreId || activeCoreId;

  return (
    <ErrorBoundary
      fallback={
        <LazyChunkError
          label={isCloud ? 'Cloud IR failed to load' : 'Local IR failed to load'}
          onClose={onClose}
        />
      }
    >
      <Suspense
        fallback={
          <ModalSkeleton
            label={isCloud ? 'Loading Cloud IR' : 'Loading Local IR'}
            onClose={onClose}
          />
        }
      >
        {isCloud ? (
          <TuyaCloudIrModal
            open={Boolean(device)}
            onClose={onClose}
            device={device}
            token={token ?? ''}
            coreId={coreId}
          />
        ) : (
          <TuyaIrModal
            token={token}
            coreId={device.coreId || activeCoreId}
            allDevices={allDevices}
            cores={cores}
            device={{
              id: device.tuyaCanonicalDeviceId || '',
              name: device.name,
              coreId: device.tuyaCanonicalCoreId,
              tuyaMode: device.tuyaMode,
              irProfile: device.tuyaIrProfile,
              online: device.online,
            }}
            onClose={onClose}
          />
        )}
      </Suspense>
    </ErrorBoundary>
  );
};
