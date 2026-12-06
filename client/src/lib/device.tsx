import { createContext, useContext, useState, type ReactNode } from 'react';
import { useDevices } from '../api/hooks.ts';

const STORAGE_KEY = 'ifeed.deviceId';

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

const SelectionContext = createContext<{ selectedId: string | null; select: (id: string) => void }>({
  selectedId: null,
  select: () => {},
});

/** Remembers which device this browser is looking at (only matters once there is more than one). */
export function DeviceSelectionProvider({ children }: { children: ReactNode }) {
  const [selectedId, setSelectedId] = useState(readStored);
  const select = (id: string) => {
    setSelectedId(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // Storage unavailable (private mode); selection still works for this visit.
    }
  };
  return <SelectionContext value={{ selectedId, select }}>{children}</SelectionContext>;
}

export function useCurrentDevice() {
  const query = useDevices();
  const { selectedId, select } = useContext(SelectionContext);
  const devices = query.data?.devices ?? [];
  const device = devices.find((d) => d.deviceId === selectedId) ?? devices[0];
  // Server clock minus browser clock, so data age is right even if the phone's clock is off.
  const clockOffsetMs = query.data ? Date.parse(query.data.serverTime) - query.dataUpdatedAt : 0;
  return { query, devices, device, select, clockOffsetMs };
}
